/**
 * Live status for claude sessions, from Claude Code's own JSONL transcripts.
 *
 * Claude Code appends every session to
 * ~/.claude/projects/<munged-cwd>/<session-id>.jsonl as it streams:
 * `user` entries are prompts/tool results, `assistant` entries wrap the raw
 * API message (model, stop_reason, usage tokens). No telemetry needed —
 * we tail the transcript of each discovered claude process into its `pid:`
 * row. Parsing is pure; the I/O helpers are small and best-effort.
 */
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { IDLE_AFTER_MS, type AgentState } from '../agents.js';
import { agentHome } from '../known-agents.js';
import { MINUTE_MS, processCwd, type UsageBucket } from './base.js';
import type { Collector } from './types.js';

export interface ClaudeSnapshot {
  state: AgentState;
  tokens: number;
  cost: number;
  model: string | null;
  lastEvent: string | null;
  /** timestamp of the last transcript entry (ms), for staleness */
  lastActivityAt: number;
  /** per-minute usage from the transcript's own timestamps, for history */
  buckets: UsageBucket[];
  /** stable id for this transcript (`claude:<session-id>`), set by
   *  fetchClaudeSnapshot — keys the usage history across restarts */
  key?: string;
}

const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

/** Fold a transcript into one row snapshot. A turn that ended (`end_turn`)
 *  or a long-quiet file is idle; a prompt, tool result or mid-turn assistant
 *  entry within the idle window is working. Tokens sum each API message's
 *  usage once (cache included): Claude Code writes one line per content
 *  block, every line repeating the same message id and usage, so lines are
 *  deduplicated by message id (last line wins). Cost only when the file
 *  carries costUSD. Fed one line at a time, so large transcripts can be
 *  streamed instead of read into memory whole. */
export class TranscriptFolder {
  private model: string | null = null;
  private lastTs = 0;
  private last: 'prompt' | 'tool_result' | 'tool_use' | 'streaming' | 'turn_end' | null = null;
  /** message key → its usage, so repeated lines of one message count once */
  private usage = new Map<string, { ts: number; model: string | null; tokens: number; cost: number }>();
  private anon = 0;

  add(line: string): void {
    if (!line.trim()) return;
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { return; }
    if (!e || typeof e !== 'object') return;
    const ts = Date.parse(e.timestamp ?? '');
    if (Number.isFinite(ts)) this.lastTs = Math.max(this.lastTs, ts);
    if (e.type === 'user') {
      const c = e.message?.content;
      const toolResult = Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result');
      this.last = toolResult ? 'tool_result' : 'prompt';
    } else if (e.type === 'assistant') {
      const m = e.message ?? {};
      if (typeof m.model === 'string') this.model = m.model;
      const u = m.usage ?? {};
      const t = num(u.input_tokens) + num(u.output_tokens)
        + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
      const c = num(e.costUSD);
      if (t > 0 || c > 0) {
        const key = typeof m.id === 'string' ? `${m.id}|${e.requestId ?? ''}` : `#${this.anon++}`;
        const prev = this.usage.get(key);
        this.usage.set(key, {
          ts: prev?.ts ?? (Number.isFinite(ts) ? ts : this.lastTs),
          model: typeof m.model === 'string' ? m.model : this.model,
          tokens: t,
          cost: c,
        });
      }
      const sr = m.stop_reason;
      this.last = sr === 'end_turn' || sr === 'stop_sequence' ? 'turn_end'
        : sr === 'tool_use' ? 'tool_use' : 'streaming';
    }
  }

  finish(nowMs = Date.now()): ClaudeSnapshot | null {
    if (!this.last) return null;
    let tokens = 0;
    let cost = 0;
    const byMinute = new Map<string, UsageBucket>();
    for (const u of this.usage.values()) {
      tokens += u.tokens;
      cost += u.cost;
      if (!(u.ts > 0)) continue;
      const bucket = Math.floor(u.ts / MINUTE_MS) * MINUTE_MS;
      const k = `${bucket}|${u.model ?? ''}`;
      const b = byMinute.get(k);
      if (b) { b.tokens += u.tokens; b.cost += u.cost; }
      else byMinute.set(k, { bucket, model: u.model, tokens: u.tokens, cost: u.cost });
    }
    const busy = this.last !== 'turn_end' && nowMs - this.lastTs <= IDLE_AFTER_MS;
    return {
      state: busy ? 'working' : 'idle',
      tokens,
      cost,
      model: this.model,
      lastEvent: busy ? (this.last === 'prompt' ? 'user_prompt' : this.last) : null,
      lastActivityAt: this.lastTs,
      buckets: [...byMinute.values()],
    };
  }
}

/** Parse a whole transcript held in memory (tests, small files). */
export function parseTranscript(text: string, nowMs = Date.now()): ClaudeSnapshot | null {
  const f = new TranscriptFolder();
  for (const line of text.split('\n')) f.add(line);
  return f.finish(nowMs);
}

/** Parse a transcript file line by line, never holding it whole — some
 *  transcripts run to 100 MB+. Null when unreadable or empty. */
export async function readTranscript(file: string, nowMs = Date.now()): Promise<ClaudeSnapshot | null> {
  const f = new TranscriptFolder();
  try {
    const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of lines) f.add(line);
  } catch {
    return null;
  }
  return f.finish(nowMs);
}

/** The fields we use from claude's per-process session file. */
export interface ClaudeSessionInfo {
  sessionId: string;
  cwd: string;
  status: string;
  /** what the session is blocked on ("permission prompt"), null when absent */
  waitingFor: string | null;
}

/** Read <home>/sessions/<pid>.json, claude's own per-process session file.
 *  Null when missing or unreadable — never throws. */
export async function readClaudeSession(pid: number, home: string): Promise<ClaudeSessionInfo | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(home, 'sessions', `${pid}.json`), 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      status: typeof raw.status === 'string' ? raw.status : '',
      waitingFor: typeof raw.waitingFor === 'string' ? raw.waitingFor : null,
    };
  } catch {
    return null;
  }
}

/** Claude's projects dir (honours CLAUDE_CONFIG_DIR like claude itself). */
export const projectsDir = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(agentHome('claude', env)!, 'projects');

/** Project-dir names claude uses for a cwd: slashes → dashes (older) or
 *  every non-alphanumeric → dashes (newer). Try both. */
export const mungedDirs = (cwd: string): string[] =>
  [...new Set([cwd.replace(/\//g, '-'), cwd.replace(/[^a-zA-Z0-9]/g, '-')])];

/** Newest .jsonl transcript in the project dirs for this cwd, or null. */
export async function findTranscript(cwd: string, dir = projectsDir()): Promise<string | null> {
  let best: { file: string; mtimeMs: number } | null = null;
  for (const name of mungedDirs(cwd)) {
    let entries: string[];
    try { entries = await readdir(path.join(dir, name)); } catch { continue; }
    for (const f of entries) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(dir, name, f);
      try {
        const st = await stat(file);
        if (!best || st.mtimeMs > best.mtimeMs) best = { file, mtimeMs: st.mtimeMs };
      } catch { /* raced away */ }
    }
  }
  return best?.file ?? null;
}

export interface TranscriptCacheEntry {
  file: string;
  mtimeMs: number;
  size: number;
  snapshot: ClaudeSnapshot;
}

/** Snapshot for one claude process, re-parsing only when its transcript
 *  changed. Unreadable cwd/file → null (row keeps discovery state).
 *  Claude's per-process session file names this process's own transcript;
 *  only without it do we guess the newest transcript in its cwd. */
export async function fetchClaudeSnapshot(
  pid: number,
  cache: Map<number, TranscriptCacheEntry>,
  nowMs = Date.now()
): Promise<ClaudeSnapshot | null> {
  const session = await readClaudeSession(pid, agentHome('claude')!);
  let st: Awaited<ReturnType<typeof stat>> | null = null;
  let file: string | null = null;
  if (session?.sessionId && session.cwd) {
    for (const name of mungedDirs(session.cwd)) {
      const candidate = path.join(projectsDir(), name, `${session.sessionId}.jsonl`);
      st = await stat(candidate).catch(() => null);
      if (st) { file = candidate; break; }
    }
  }
  if (!file) {
    // no session file, or its transcript is gone: fall back to the newest
    const cwd = await processCwd(pid);
    if (!cwd) return null;
    file = await findTranscript(cwd);
    if (!file) return null;
    st = await stat(file).catch(() => null);
    if (!st) return null;
  }
  if (!file || !st) return null;
  const hit = cache.get(pid);
  let snapshot: ClaudeSnapshot;
  if (hit && hit.file === file && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    snapshot = hit.snapshot;
  } else {
    const parsed = await readTranscript(file, nowMs);
    if (!parsed) return null;
    snapshot = { ...parsed, key: `claude:${path.basename(file, '.jsonl')}` };
    cache.set(pid, { file, mtimeMs: st.mtimeMs, size: st.size, snapshot });
  }
  // claude's own word wins over the transcript's last line. Applied fresh
  // each scan (the session file is tiny and read every time), never cached.
  // Any other status, or no session file, falls through to the transcript.
  if (session?.status === 'waiting') {
    const why = session.waitingFor === 'permission prompt' ? 'approval' : session.waitingFor ?? 'waiting';
    return { ...snapshot, state: 'blocked', lastEvent: why };
  }
  if (session?.status === 'idle') {
    return { ...snapshot, state: 'idle', lastEvent: null };
  }
  if (session?.status === 'busy') {
    return { ...snapshot, state: 'working', lastEvent: snapshot.lastEvent ?? 'busy' };
  }
  // a cached "working" goes stale between writes, same rule as telemetry
  if (snapshot.state === 'working' && nowMs - snapshot.lastActivityAt > IDLE_AFTER_MS) {
    return { ...snapshot, state: 'idle', lastEvent: null };
  }
  return snapshot;
}

/** The claude collector: tails each live process's transcript, caching the
 *  parse per pid until the file changes. */
const cache = new Map<number, TranscriptCacheEntry>();

export const claudeCollector: Collector = {
  async snapshot(ctx) {
    try {
      const snap = await fetchClaudeSnapshot(ctx.pid, cache, ctx.now);
      if (!snap) return null;
      return {
        state: snap.state,
        lastEvent: snap.lastEvent,
        model: snap.model,
        tokens: snap.tokens,
        cost: snap.cost,
        ...(snap.key
          ? { usage: { key: snap.key, buckets: snap.buckets }, sessionId: snap.key.slice('claude:'.length) }
          : {}),
      };
    } catch {
      return null;
    }
  },
  forget(pid) {
    cache.delete(pid);
  },
};
