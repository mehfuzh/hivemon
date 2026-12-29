import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Cursor's project folder slug for a given absolute cwd.
 *
 * Cursor writes per-chat transcripts under
 * `~/.cursor/projects/<slug>/agent-transcripts/`, where the slug is the
 * absolute path with every run of non-alphanumeric characters collapsed
 * to a single `-` and the ends trimmed. So `/home/dev/src/.worktrees/app`
 * becomes `home-dev-src-worktrees-app`.
 */
export function cursorProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Find the newest cursor transcript a process touched after it started.
 *
 * Given a process's cwd and start time (ms since epoch, as returned by
 * `processStartMs`), returns the path of the transcript file in
 * `<home>/projects/<slug>/agent-transcripts/`. Prefers the file whose
 * birthtime is the most recent of all those born at or after `startedAtMs`
 * (a brand-new chat started by this process). If nothing was born after
 * the process started, falls back to the file with the latest `mtimeMs`
 * at or after `startedAtMs` — a resumed chat keeps writing to the same
 * file, so its birthtime predates the current process but its mtime
 * tracks the active session. Returns `null` if no transcript has been
 * touched since the process started.
 */
export async function findCursorTranscript(
  home: string,
  cwd: string,
  startedAtMs: number,
): Promise<string | null> {
  const dir = path.join(home, 'projects', cursorProjectSlug(cwd), 'agent-transcripts');
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  let byBirth: { path: string; birthtimeMs: number } | null = null;
  let byMtime: { path: string; mtimeMs: number } | null = null;
  for (const name of entries) {
    if (!name.endsWith('.txt')) continue;
    const full = path.join(dir, name);
    let stats;
    try {
      stats = await stat(full);
    } catch {
      continue;
    }
    if (stats.birthtimeMs >= startedAtMs) {
      if (byBirth === null || stats.birthtimeMs > byBirth.birthtimeMs) {
        byBirth = { path: full, birthtimeMs: stats.birthtimeMs };
      }
    }
    if (stats.mtimeMs >= startedAtMs) {
      if (byMtime === null || stats.mtimeMs > byMtime.mtimeMs) {
        byMtime = { path: full, mtimeMs: stats.mtimeMs };
      }
    }
  }
  return byBirth?.path ?? byMtime?.path ?? null;
}
