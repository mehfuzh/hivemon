/**
 * Live status for codex sessions, from Codex's own rollout transcripts.
 *
 * Codex appends every session event to
 * ~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<session-id>.jsonl.
 * The first line is a `session_meta` record whose payload carries the
 * session id, the cwd codex was started in, and the session's start time —
 * enough to tie a discovered process to its rollout without reading more
 * than one line per candidate file.
 */
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { AgentState } from '../agents.js';
import { agentHome } from '../known-agents.js';
import { processCwd, processStartMs } from './base.js';
import type { Collector } from './types.js';

/** Codex's sessions dir (honours CODEX_HOME like codex itself). */
export const codexSessionsDir = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(agentHome('codex', env)!, 'sessions');

/** How many of the newest rollout files to inspect for one process. */
export const MAX_ROLLOUTS = 10;

/** ps start times are coarse and the meta line is written moments after
 *  startup, so a rollout may appear to start slightly before its process.
 *  Anything earlier than this slack belongs to an older session. */
export const START_TOLERANCE_MS = 60_000;

export interface CodexRollout {
  file: string;
  sessionId: string;
  /** session start (ms), from session_meta's own payload timestamp */
  startedAt: number;
}

const FIRST_LINE_CHUNK = 64 * 1024;
const FIRST_LINE_MAX = 1024 * 1024;

/** First line of a file without reading the rest — rollout tails grow
 *  unbounded and only the session_meta header is needed here. Null when
 *  unreadable or empty; never throws. */
async function readFirstLine(file: string): Promise<string | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(file, 'r');
    const buf = Buffer.alloc(FIRST_LINE_CHUNK);
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < FIRST_LINE_MAX) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      const nl = chunk.indexOf(0x0a);
      if (nl >= 0) {
        chunks.push(chunk.subarray(0, nl));
        return Buffer.concat(chunks).toString('utf8');
      }
      chunks.push(Buffer.from(chunk)); // copy: buf is reused by the next read
      total += bytesRead;
    }
    return chunks.length ? Buffer.concat(chunks).toString('utf8') : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** The newest `limit` rollout files under sessions/YYYY/MM/DD, newest
 *  first. Year/month/day dirs and rollout names all sort chronologically,
 *  so a lexical walk is enough — no stat() per file. */
async function newestRollouts(dir: string, limit: number): Promise<string[]> {
  const out: string[] = [];
  const sorted = async (p: string, re: RegExp): Promise<string[]> => {
    try {
      return (await readdir(p)).filter((n) => re.test(n)).sort().reverse();
    } catch {
      return [];
    }
  };
  for (const y of await sorted(dir, /^\d{4}$/)) {
    for (const m of await sorted(path.join(dir, y), /^\d{2}$/)) {
      for (const d of await sorted(path.join(dir, y, m), /^\d{2}$/)) {
        const dayDir = path.join(dir, y, m, d);
        for (const f of await sorted(dayDir, /^rollout-.*\.jsonl$/)) {
          out.push(path.join(dayDir, f));
          if (out.length >= limit) return out;
        }
      }
    }
  }
  return out;
}

/** The rollout file of a codex process started at `startedAtMs` in `cwd`:
 *  among the newest few rollouts, the newest one whose session_meta cwd
 *  matches, ignoring rollouts from before the process started (beyond
 *  START_TOLERANCE_MS). Newest rather than closest: `/new` starts a later
 *  rollout in the same process, and that one is the live session. Files
 *  in `exclude` are skipped — they belong to other processes. Null when
 *  none matches; never throws. */
export async function findCodexRollout(
  cwd: string,
  startedAtMs: number,
  dir = codexSessionsDir(),
  limit = MAX_ROLLOUTS,
  exclude?: ReadonlySet<string>
): Promise<CodexRollout | null> {
  let best: CodexRollout | null = null;
  for (const file of await newestRollouts(dir, limit)) {
    if (exclude?.has(file)) continue; // another process's session
    const line = await readFirstLine(file);
    if (!line) continue;
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { continue; }
    const p = e?.type === 'session_meta' ? e.payload : null;
    if (!p || p.cwd !== cwd || typeof p.session_id !== 'string') continue;
    const startedAt = Date.parse(p.timestamp ?? '');
    if (!Number.isFinite(startedAt)) continue;
    // from before this process existed: another session's rollout
    if (startedAt < startedAtMs - START_TOLERANCE_MS) continue;
    // newest wins: /new starts a later rollout in the same process
    if (!best || startedAt > best.startedAt) {
      best = { file, sessionId: p.session_id, startedAt };
    }
  }
  return best;
}

/** How close the mtime of a thread's reference file must be to the
 *  process start for a resumed session to count as that process's. */
export const OPEN_TOLERANCE_MS = 5_000;

/** The rollout under `dir` whose name ends with the thread id, newest day
 *  folders first. Null when there is none; never throws. */
async function rolloutById(dir: string, id: string): Promise<string | null> {
  const suffix = `-${id}.jsonl`;
  const sorted = async (p: string): Promise<string[]> => {
    try {
      return (await readdir(p)).sort().reverse();
    } catch {
      return [];
    }
  };
  for (const y of await sorted(dir)) {
    for (const m of await sorted(path.join(dir, y))) {
      for (const d of await sorted(path.join(dir, y, m))) {
        const hit = (await sorted(path.join(dir, y, m, d))).find((f) => f.startsWith('rollout-') && f.endsWith(suffix));
        if (hit) return path.join(dir, y, m, d, hit);
      }
    }
  }
  return null;
}

/** The rollout of a resumed codex session. `codex resume` keeps appending
 *  to the old rollout, whose session_meta is older than the process, so
 *  findCodexRollout skips it. Codex touches
 *  `<home>/tui-thread-reference-capabilities/<thread-id>` when a TUI opens
 *  a thread, new or resumed, so the file touched when the process started
 *  names its thread. Only a thread whose rollout matches `cwd` counts:
 *  another folder's session is never this process's. Files in `exclude`
 *  are skipped. Null when nothing
 *  matches; never throws. */
export async function findResumedRollout(
  home: string,
  cwd: string,
  startedAtMs: number,
  exclude?: ReadonlySet<string>
): Promise<CodexRollout | null> {
  const refs = path.join(home, 'tui-thread-reference-capabilities');
  let ids: string[];
  try {
    ids = await readdir(refs);
  } catch {
    return null;
  }
  const opened: Array<{ id: string; gap: number }> = [];
  for (const id of ids) {
    const st = await stat(path.join(refs, id)).catch(() => null);
    const gap = st ? Math.abs(st.mtimeMs - startedAtMs) : Infinity;
    if (gap <= OPEN_TOLERANCE_MS) opened.push({ id, gap });
  }
  let best: (CodexRollout & { gap: number }) | null = null;
  for (const { id, gap } of opened) {
    const file = await rolloutById(path.join(home, 'sessions'), id);
    if (!file || exclude?.has(file)) continue;
    const line = await readFirstLine(file);
    let p: Record<string, any> | null = null;
    try { p = line ? JSON.parse(line)?.payload ?? null : null; } catch { /* torn header */ }
    if (!p || typeof p.session_id !== 'string') continue;
    const startedAt = Date.parse(p.timestamp ?? '');
    if (!Number.isFinite(startedAt)) continue;
    if (p.cwd !== cwd) continue; // another folder's session
    if (!best || gap < best.gap) best = { file, sessionId: p.session_id, startedAt, gap };
  }
  return best && { file: best.file, sessionId: best.sessionId, startedAt: best.startedAt };
}

export interface CodexSnapshot {
  state: AgentState;
  lastEvent: string | null;
  model: string | null;
  /** cumulative session tokens, from the last token_count record */
  tokens: number;
  sessionId: string | null;
  /** timestamp of the last rollout record (ms), for staleness */
  lastActivityAt: number;
  /** when the pending escalation ask started (ms), null when not blocked */
  blockedSince: number | null;
}

/** Does this tool call ask to run outside the sandbox? Codex wraps exec in
 *  a script (`tools.exec_command({...})`), so the flag usually sits inside
 *  the call's input/arguments text rather than as a structured field. */
const ESCALATED_RE = /sandbox_permissions\s*:\s*['"]require_escalated['"]/;
const isEscalated = (p: Record<string, any>): boolean =>
  p.sandbox_permissions === 'require_escalated' ||
  (typeof p.input === 'string' && ESCALATED_RE.test(p.input)) ||
  (typeof p.arguments === 'string' && ESCALATED_RE.test(p.arguments));

/** Fold a rollout into one snapshot. `task_started` opens a turn (working);
 *  `task_complete`/`turn_aborted` close it (idle). An open turn stays working
 *  however long the silence: codex writes nothing while a command runs, and
 *  always records the turn's end — a staleness check would fake idle mid-build.
 *  Codex never writes an approval event, but an escalated exec call with no
 *  output yet is the user being asked — blocked (`approval:exec`, like
 *  copilot), and `blockedSince` says since when. Only when the turn's
 *  approvals_reviewer is "user": an auto-reviewer answers those itself.
 *  Tokens come from the last token_count's cumulative total. Fed one line
 *  at a time so large rollouts can be streamed. */
export class RolloutFolder {
  private sawRecord = false;
  private sessionId: string | null = null;
  private model: string | null = null;
  private tokens = 0;
  private turnOpen = false;
  private reviewerIsUser = false;
  private lastTs = 0;
  /** call_id → when the escalated call was written (ms) */
  private escalated = new Map<string, number>();

  add(line: string): void {
    if (!line.trim()) return;
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { return; } // torn tail of a live rollout
    if (!e || typeof e !== 'object') return;
    const ts = Date.parse(e.timestamp ?? '');
    if (Number.isFinite(ts)) this.lastTs = Math.max(this.lastTs, ts);
    const p = e.payload ?? {};
    switch (e.type) {
      case 'session_meta':
        if (typeof p.session_id === 'string') this.sessionId = p.session_id;
        break;
      case 'turn_context':
        if (typeof p.model === 'string') this.model = p.model;
        this.reviewerIsUser = p.approvals_reviewer === 'user';
        break;
      case 'event_msg':
        if (p.type === 'task_started') {
          this.turnOpen = true;
          this.escalated.clear();
        } else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
          this.turnOpen = false;
          // an ended turn isn't waiting on anyone, whatever is still open
          this.escalated.clear();
        } else if (p.type === 'token_count') {
          const total = p.info?.total_token_usage;
          const t = total?.total_tokens;
          if (typeof t === 'number' && Number.isFinite(t) && t > 0) this.tokens = t;
        }
        break;
      case 'response_item':
        if (
          (p.type === 'custom_tool_call' || p.type === 'function_call') &&
          (p.name === 'exec' || p.name === 'shell') &&
          typeof p.call_id === 'string' &&
          this.reviewerIsUser &&
          isEscalated(p)
        ) {
          this.escalated.set(p.call_id, Number.isFinite(ts) ? ts : this.lastTs);
        } else if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
          // answered (approved, declined or failed): no longer asking
          this.escalated.delete(p.call_id);
        }
        break;
    }
    this.sawRecord = true;
  }

  finish(): CodexSnapshot | null {
    if (!this.sawRecord) return null;
    let blockedSince: number | null = null;
    for (const since of this.escalated.values()) {
      if (blockedSince === null || since < blockedSince) blockedSince = since;
    }
    const state: AgentState =
      blockedSince !== null ? 'blocked' : this.turnOpen ? 'working' : 'idle';
    return {
      state,
      lastEvent: state === 'blocked' ? 'approval:exec' : state === 'working' ? 'turn' : null,
      model: this.model,
      tokens: this.tokens,
      sessionId: this.sessionId,
      lastActivityAt: this.lastTs,
      blockedSince,
    };
  }
}

/** Parse a whole rollout held in memory (tests, small files). */
export function parseCodexRollout(text: string): CodexSnapshot | null {
  const f = new RolloutFolder();
  for (const line of text.split('\n')) f.add(line);
  return f.finish();
}

/** How long an escalation must sit unanswered before the row shows blocked.
 *  The parser's read is a guess (codex writes no approval event), and every
 *  blocked transition rings the bell — a quick answer shouldn't ring. */
export const BLOCKED_GRACE_MS = 5_000;

/** How often an idle session's rollout match is re-checked: `/new` starts
 *  a fresh rollout in the same process, and the row should follow it. */
export const RESCAN_IDLE_MS = 30_000;

/** Incremental parse of one rollout: the folder keeps the folded state,
 *  `offset` counts the bytes of complete lines already fed to it. A torn
 *  last line is left on disk for the next read. */
interface RolloutParseState {
  file: string;
  folder: RolloutFolder;
  offset: number;
  mtimeMs: number;
  size: number;
  snapshot: CodexSnapshot | null;
}

/** The codex collector: ties each live process to its rollout by cwd and
 *  start time, then reads only the bytes appended since the last parse —
 *  rollouts grow large and codex only ever appends. Codex writes the
 *  rollout only after the first prompt, so a pid with no match is retried
 *  on every tick until one turns up. While the session is idle the match
 *  is re-checked at most every RESCAN_IDLE_MS, so a `/new` rollout started
 *  by the same process is picked up. */
const rollouts = new Map<number, CodexRollout>(); // pid -> matched rollout
const parses = new Map<number, RolloutParseState>(); // pid -> incremental parse
const rescans = new Map<number, number>(); // pid -> last idle re-lookup (ms)

/** Rollout files other pids already own: two codex processes can share a
 *  cwd, and neither may claim the other's session. The scan snapshots all
 *  pids at once, so a claim checks this again after its last await and
 *  sets it with no await in between: of two pids that found the same file
 *  in the same tick, only the first takes it. */
const takenByOthers = (pid: number): Set<string> => {
  const taken = new Set<string>();
  for (const [p, r] of rollouts) if (p !== pid) taken.add(r.file);
  return taken;
};

export const codexCollector: Collector = {
  async snapshot(ctx) {
    try {
      let rollout = rollouts.get(ctx.pid);
      if (!rollout) {
        const cwd = await processCwd(ctx.pid);
        const startedAt = await processStartMs(ctx.pid);
        if (!cwd || startedAt === null) return null;
        const taken = takenByOthers(ctx.pid);
        const found =
          (await findCodexRollout(cwd, startedAt, codexSessionsDir(ctx.env), MAX_ROLLOUTS, taken)) ??
          (await findResumedRollout(path.dirname(codexSessionsDir(ctx.env)), cwd, startedAt, taken));
        if (!found) return null; // no prompt yet — look again next tick
        // another pid claimed it while this one was searching
        if (takenByOthers(ctx.pid).has(found.file)) return null;
        rollouts.set(ctx.pid, found);
        rescans.set(ctx.pid, ctx.now);
        rollout = found;
      } else if (
        parses.get(ctx.pid)?.snapshot?.state === 'idle' &&
        ctx.now - (rescans.get(ctx.pid) ?? 0) >= RESCAN_IDLE_MS
      ) {
        // idle: /new may have started a newer rollout in this same process
        rescans.set(ctx.pid, ctx.now);
        const cwd = await processCwd(ctx.pid);
        const startedAt = await processStartMs(ctx.pid);
        if (cwd && startedAt !== null) {
          const found = await findCodexRollout(cwd, startedAt, codexSessionsDir(ctx.env), MAX_ROLLOUTS, takenByOthers(ctx.pid));
          if (
            found &&
            found.file !== rollout.file &&
            found.startedAt > rollout.startedAt &&
            !takenByOthers(ctx.pid).has(found.file) // claimed while searching
          ) {
            rollouts.set(ctx.pid, found);
            parses.delete(ctx.pid);
            rollout = found;
          }
        }
      }
      const st = await stat(rollout.file).catch(() => null);
      if (!st) return null;
      let ps = parses.get(ctx.pid);
      // a different rollout or a shrunken file: the folded state is stale
      if (!ps || ps.file !== rollout.file || st.size < ps.size) {
        ps = { file: rollout.file, folder: new RolloutFolder(), offset: 0, mtimeMs: -1, size: -1, snapshot: null };
        parses.set(ctx.pid, ps);
      }
      if (ps.mtimeMs !== st.mtimeMs || ps.size !== st.size) {
        const fh = await open(rollout.file, 'r');
        try {
          const len = Math.max(0, st.size - ps.offset);
          const buf = Buffer.alloc(len);
          let got = 0;
          while (got < len) {
            const { bytesRead } = await fh.read(buf, got, len - got, ps.offset + got);
            if (!bytesRead) break;
            got += bytesRead;
          }
          const chunk = buf.subarray(0, got);
          // feed only complete lines; a torn tail waits for the next read.
          // 0x0a never occurs inside a multi-byte UTF-8 sequence, so
          // cutting the buffer at a newline is safe.
          const nl = chunk.lastIndexOf(0x0a);
          if (nl >= 0) {
            for (const line of chunk.subarray(0, nl + 1).toString('utf8').split('\n')) {
              ps.folder.add(line);
            }
            ps.offset += nl + 1;
          }
        } finally {
          await fh.close().catch(() => {});
        }
        ps.mtimeMs = st.mtimeMs;
        ps.size = st.size;
        ps.snapshot = ps.folder.finish();
      }
      const s = ps.snapshot;
      if (!s) return null; // nothing complete on disk yet
      // hold blocked back until the ask has been pending a while — decided
      // per tick, not cached, so it flips even when the file is unchanged
      let state = s.state;
      let lastEvent = s.lastEvent;
      if (state === 'blocked' && (s.blockedSince === null || ctx.now - s.blockedSince < BLOCKED_GRACE_MS)) {
        state = 'working';
        lastEvent = 'turn';
      }
      return {
        state,
        lastEvent,
        model: s.model,
        tokens: s.tokens,
        sessionId: s.sessionId ?? rollout.sessionId,
      };
    } catch {
      return null;
    }
  },
  forget(pid) {
    rollouts.delete(pid);
    parses.delete(pid);
    rescans.delete(pid);
  },
};
