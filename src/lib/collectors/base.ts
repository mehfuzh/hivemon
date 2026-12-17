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
