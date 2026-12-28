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
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { agentHome } from '../known-agents.js';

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
 *  among the newest few rollouts, the one whose session_meta cwd matches
 *  and whose start is closest to the process's, ignoring rollouts from
 *  before the process started (beyond START_TOLERANCE_MS). Null when none
 *  matches; never throws. */
export async function findCodexRollout(
  cwd: string,
  startedAtMs: number,
  dir = codexSessionsDir(),
  limit = MAX_ROLLOUTS
): Promise<CodexRollout | null> {
  let best: CodexRollout | null = null;
  for (const file of await newestRollouts(dir, limit)) {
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
    if (!best || Math.abs(startedAt - startedAtMs) < Math.abs(best.startedAt - startedAtMs)) {
      best = { file, sessionId: p.session_id, startedAt };
    }
  }
  return best;
}
