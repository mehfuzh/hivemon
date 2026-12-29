/**
 * The grok-pager CLI keeps its live sessions in a single file at
 * `<home>/active_sessions.json`: an array of objects, one per session,
 * each naming its `session_id`, `pid`, `cwd` and `opened_at` (and the
 * `pid_start` field, used by the collector the same way the cursor
 * collector uses `processStartMs`). This file is the index the CLI
 * itself uses to tie a running process to its journal under
 * `<home>/logs/unified.jsonl`, so we use it the same way.
 */
import { open, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { processStartMs } from './base.js';
import type { Collector, Snapshot } from './types.js';

/** The Grok agent host's data folder: `GROK_HOME` if set, else `~/.grok`. */
export function grokHome(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.GROK_HOME?.trim() || path.join(home, '.grok');
}

/** One entry in `<home>/active_sessions.json`. Only the fields the
 *  collector needs today are required; `pid_start`, `cwd` and
 *  `opened_at` are carried through so the future collector doesn't
 *  have to re-parse the file. */
export interface GrokSession {
  session_id: string;
  pid: number;
  pid_start?: number;
  cwd?: string;
  opened_at?: string;
}

/** The entry in `<home>/active_sessions.json` whose `pid` matches, or
 *  `null` if no session claims it. Best-effort: a missing file, a
 *  malformed JSON body, or a root that isn't an array all yield
 *  `null` rather than throwing, so a future collector can call this
 *  unconditionally on every tick. Entries that aren't objects, or
 *  that have no `pid`, are skipped. */
export async function findGrokSession(home: string, pid: number): Promise<GrokSession | null> {
  const file = path.join(home, 'active_sessions.json');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as GrokSession;
    if (typeof e.pid === 'number' && e.pid === pid) return e;
  }
  return null;
}

/** A grok session's turn state, from its events in `<home>/logs/unified.jsonl`.
 *  A turn start or phase change means working. `turn.complete` means idle, and
 *  so does `agent-host live turn failed`, because a failed turn never logs
 *  `turn.complete`. Other messages don't move the state. */
export type GrokTurnState = 'working' | 'idle';

/** Fold one unified.jsonl line into the per-session states. Lines that don't
 *  parse (a torn tail) and lines with no `sid` are skipped. */
export function applyGrokLine(states: Map<string, GrokTurnState>, line: string): void {
  const t = line.trim();
  if (!t) return;
  let e: { sid?: unknown; msg?: unknown };
  try { e = JSON.parse(t); } catch { return; }
  if (!e || typeof e !== 'object' || typeof e.sid !== 'string') return;
  switch (e.msg) {
    case 'agent-host live turn started':
    case 'turn.phase_transition':
      states.set(e.sid, 'working');
      break;
    case 'turn.complete':
    case 'agent-host live turn failed':
      states.set(e.sid, 'idle');
      break;
  }
}

/** The state of one session after these lines. No lines for it means idle. */
export function grokTurnState(lines: readonly string[], sid: string): GrokTurnState {
  const states = new Map<string, GrokTurnState>();
  for (const line of lines) applyGrokLine(states, line);
  return states.get(sid) ?? 'idle';
}

/** Follows the shared unified.jsonl for every session at once. Each `update()`
 *  reads only the bytes added since the last call. A half-written last line is
 *  left on disk for the next read, and a file that shrank is read again from
 *  the start. */
export class GrokJournal {
  private offset = 0;
  readonly states = new Map<string, GrokTurnState>();

  constructor(readonly file: string) {}

  async update(): Promise<void> {
    const fh = await open(this.file, 'r').catch(() => null);
    if (!fh) return;
    try {
      const { size } = await fh.stat();
      if (size < this.offset) {
        this.offset = 0;
        this.states.clear();
      }
      if (size === this.offset) return;
      const buf = Buffer.alloc(size - this.offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset);
      // A newline byte never sits inside a multi-byte UTF-8 character, so
      // cutting at the last one is safe.
      const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (end < 0) return;
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
        applyGrokLine(this.states, line);
      }
      this.offset += end + 1;
    } finally {
      await fh.close();
    }
  }
}

/** The model and token total for a session, from the small files the host keeps
 *  in `<home>/agent-host/sessions/<sid>/`. `grok-session-model` names the model
 *  picked for the session, where `default` is cursor's Auto. `usage.json` keeps
 *  running token totals. A missing or unreadable file leaves its field out. */
export async function readGrokSessionInfo(home: string, sid: string): Promise<{ model?: string; tokens?: number }> {
  const dir = path.join(home, 'agent-host', 'sessions', sid);
  const out: { model?: string; tokens?: number } = {};
  const model = (await readFile(path.join(dir, 'grok-session-model'), 'utf8').catch(() => '')).trim();
  if (model) out.model = model === 'default' ? 'auto' : model;
  try {
    const usage = JSON.parse(await readFile(path.join(dir, 'usage.json'), 'utf8'));
    const total = usage?.session?.totalTokens;
    if (typeof total === 'number' && Number.isFinite(total)) out.tokens = total;
  } catch {
    // no usage yet, or a write in progress
  }
  return out;
}

/** One reader per unified.jsonl serves every pid. */
const journals = new Map<string, GrokJournal>();

/** The Grok agent host collector. It answers only for a pid listed in
 *  active_sessions.json whose start time matches the entry, because a crashed
 *  host can leave a stale entry whose pid was later reused. Cursor's collector
 *  calls it first, and anything that launches the host under its own name can
 *  use it directly. */
export const grokCollector: Collector = {
  async snapshot(ctx): Promise<Snapshot | null> {
    try {
      const home = grokHome(ctx.env);
      const session = await findGrokSession(home, ctx.pid);
      if (!session) return null;
      if (typeof session.pid_start === 'number') {
        const startedAtMs = await processStartMs(ctx.pid);
        // pid_start is in microseconds, and ps start times have whole seconds.
        if (startedAtMs !== null && Math.abs(session.pid_start / 1000 - startedAtMs) > 2_000) return null;
      }
      const file = path.join(home, 'logs', 'unified.jsonl');
      let journal = journals.get(file);
      if (!journal) journals.set(file, (journal = new GrokJournal(file)));
      await journal.update();
      const state = journal.states.get(session.session_id) ?? 'idle';
      const info = await readGrokSessionInfo(home, session.session_id);
      return { state, lastEvent: state === 'working' ? 'turn' : null, sessionId: session.session_id, ...info };
    } catch {
      return null;
    }
  },
  // Session state is keyed by session id in the shared journal, so there is
  // nothing per pid to drop.
  forget() {},
};
