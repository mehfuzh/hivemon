/** Shared helpers for the per-agent collectors. */
import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Tokens and cost one model used in one minute (bucket = minute start, ms). */
export interface UsageBucket {
  bucket: number;
  model: string | null;
  tokens: number;
  cost: number;
}

export const MINUTE_MS = 60_000;

/** Working directory of a live process: lsof on macOS, /proc on Linux. */
export async function processCwd(pid: number): Promise<string | null> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
      const line = stdout.split('\n').find((l) => l.startsWith('n'));
      return line ? line.slice(1) : null;
    }
    return await readlink(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

/** When a live process started (ms since epoch), from `ps -o lstart=`.
 *  Works on macOS and Linux; whole-second precision is all ps gives.
 *  Null when the process is gone or ps can't answer; never throws. */
export async function processStartMs(pid: number): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C' }, // the date format follows the locale
    });
    const ms = Date.parse(stdout.trim()); // e.g. "Mon Dec 28 15:21:38 2026", local time
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

/** Whether `pid` has any live child that started at or after `sinceMs`.
 *  Used by the cursor collector to flag a session as still working while a
 *  shell command launched after the transcript's last write is still running:
 *  cursor doesn't write the tool call (or its `[Tool result]`) to the
 *  transcript until it finishes, so the parsed tail looks idle even though
 *  work is happening. Children of the cursor-agent pid that predate the
 *  transcript's last write — e.g. a long-lived `sh` plus a node helper that
 *  the agent spawned before the last transcript rewrite — are not counted as
 *  evidence of current work.
 *  Uses `ps -axo pid=,ppid=,lstart=` with the locale forced to C (matching
 *  `processStartMs`), and parses the trailing five tokens of each row as
 *  the locale-formatted lstart timestamp. Null/missing ps output, an
 *  unparseable lstart, or a stale pid ⇒ `false`. Never throws. */
export async function hasChildStartedAfter(pid: number, sinceMs: number): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,lstart='], {
      env: { ...process.env, LC_ALL: 'C' },
    });
    const target = String(pid);
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      // columns: 0 = child's pid, 1 = ppid, then lstart = 5 whitespace-separated tokens
      // (e.g. "Mon Dec 28 15:21:38 2026"). Headers are suppressed by `=`.
      if (parts.length < 7) continue;
      if (parts[1] !== target) continue;
      const lstart = parts.slice(-5).join(' ');
      const ms = Date.parse(lstart);
      // lstart only has whole seconds, so compare against the second sinceMs falls in.
      if (Number.isFinite(ms) && ms >= Math.floor(sinceMs / 1000) * 1000) return true;
    }
    return false;
  } catch {
    return false;
  }
}
