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
