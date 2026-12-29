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

/**
 * Cursor transcript activity.
 *
 * `'idle'` — the last turn looks finished: the most recent `user:` block
 * is followed by an `assistant:` block whose last non-empty line is plain
 * text (not a `[Tool call]`, `[Tool result]`, or `[Thinking]` marker).
 * `'working'` — anything else after the last `user:` (no assistant yet,
 * or ending on a tool / thinking marker) means the model is still busy.
 */
export type CursorActivity = 'working' | 'idle';

const CURSOR_TOOL_LINE_PREFIXES = ['[Tool call]', '[Tool result]', '[Thinking]'] as const;

/**
 * Tell whether a cursor transcript looks idle or actively working.
 *
 * Splits the text into lines and walks them twice:
 *   1. scans from the end to find the last `user:` line — if there isn't
 *      one, the file is idle (an empty file lands here);
 *   2. scans forward from that line to find the next `assistant:` line —
 *      if there isn't one, the turn is `'working'` (user spoke, no reply);
 *   3. inside that assistant block, picks the last non-empty line and
 *      checks whether it starts with one of `[Tool call]`, `[Tool result]`,
 *      `[Thinking]` — or with two spaces, which is the indented argument
 *      line that follows a `[Tool call]` marker (`  path: …`,
 *      `  command: …`, …). Plain text tail ⇒ `'idle'`, tool/thinking
 *      tail ⇒ `'working'`. An empty assistant block also counts as
 *      `'working'`.
 *
 * Pure: no I/O, no filesystem access — just text in, label out.
 */
export function parseCursorTranscript(text: string): CursorActivity {
  const lines = text.split('\n');

  let lastUser = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('user:')) {
      lastUser = i;
      break;
    }
  }
  if (lastUser === -1) return 'idle';

  let assistant = -1;
  for (let i = lastUser + 1; i < lines.length; i++) {
    if (lines[i].startsWith('assistant:')) {
      assistant = i;
      break;
    }
  }
  if (assistant === -1) return 'working';

  let lastNonEmpty: string | null = null;
  for (let i = lines.length - 1; i > assistant; i--) {
    if (lines[i].startsWith('user:')) break;
    if (lines[i].trim().length > 0) {
      lastNonEmpty = lines[i];
      break;
    }
  }
  if (lastNonEmpty === null) return 'working';

  // Indented argument lines (`  path: …`, `  command: …`, …) belong to the
  // `[Tool call]` marker on the line above — the assistant is still mid-call.
  if (lastNonEmpty.startsWith('  ')) return 'working';
  for (const prefix of CURSOR_TOOL_LINE_PREFIXES) {
    if (lastNonEmpty.startsWith(prefix)) return 'working';
  }
  return 'idle';
}
