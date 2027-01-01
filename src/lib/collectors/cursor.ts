import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { agentHome } from '../known-agents.js';
import { hasChildStartedAfter, processCwd, processStartMs } from './base.js';
import { grokCollector } from './grok.js';
import type { Collector } from './types.js';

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

/** How often an idle cursor session's transcript match is re-checked: a new
 *  chat in the same project writes a fresh .txt, and the row should follow it. */
export const CURSOR_RESCAN_IDLE_MS = 30_000;

interface CursorParseState {
  mtimeMs: number;
  size: number;
  activity: CursorActivity;
}

/** The cursor collector: ties each live process to its transcript by cwd and
 *  start time, then re-reads only when the file's size or mtime changes.
 *  Unlike codex's append-only rollouts, cursor rewrites each transcript
 *  whole on every update, so there is no incremental offset to track —
 *  reading the file in full whenever its stat changes is the whole story.
 *  While the session is idle the match is re-checked at most every
 *  CURSOR_RESCAN_IDLE_MS, so a new chat started in the same project by the
 *  same process is picked up and the cached parse is dropped. */
const matches = new Map<number, string>(); // pid -> transcript file
const cached = new Map<number, CursorParseState>(); // pid -> last parse
const rescans = new Map<number, number>(); // pid -> last idle re-lookup (ms)

export const cursorCollector: Collector = {
  async snapshot(ctx) {
    try {
      // Newer installs run on the Grok agent host, older ones write transcripts.
      const grok = await grokCollector.snapshot(ctx);
      if (grok) return grok;
      const home = agentHome('cursor', ctx.env);
      if (!home) return null;
      let file = matches.get(ctx.pid);
      if (!file) {
        const cwd = await processCwd(ctx.pid);
        const startedAtMs = await processStartMs(ctx.pid);
        if (!cwd || startedAtMs === null) return null;
        const found = await findCursorTranscript(home, cwd, startedAtMs);
        if (!found) return null; // no chat yet — look again next tick
        matches.set(ctx.pid, found);
        rescans.set(ctx.pid, ctx.now);
        file = found;
      } else if (
        cached.get(ctx.pid)?.activity === 'idle' &&
        ctx.now - (rescans.get(ctx.pid) ?? 0) >= CURSOR_RESCAN_IDLE_MS
      ) {
        // idle: a new chat may have started in this same process/project
        rescans.set(ctx.pid, ctx.now);
        const cwd = await processCwd(ctx.pid);
        const startedAtMs = await processStartMs(ctx.pid);
        if (cwd && startedAtMs !== null) {
          const found = await findCursorTranscript(home, cwd, startedAtMs);
          if (found && found !== file) {
            matches.set(ctx.pid, found);
            cached.delete(ctx.pid);
            file = found;
          }
        }
      }
      const st = await stat(file).catch(() => null);
      if (!st) return null;
      let ps = cached.get(ctx.pid);
      // size or mtime moved: the file was rewritten, re-parse the whole thing
      if (!ps || ps.mtimeMs !== st.mtimeMs || ps.size !== st.size) {
        const text = await readFile(file, 'utf8').catch(() => '');
        ps = { mtimeMs: st.mtimeMs, size: st.size, activity: parseCursorTranscript(text) };
        cached.set(ctx.pid, ps);
      }
      // If the transcript tail is idle but the cursor-agent pid has a child
      // started after the transcript's last write (e.g. a long Shell command
      // that hasn't finished yet), the tool hasn't been written to the
      // transcript yet — bump to working. Children that predate the
      // transcript (long-running helpers like `sh` + node that the agent
      // spawned before the last rewrite) don't count as evidence of current
      // work, so we pass the cached mtime as the cutoff.
      let activity = ps.activity;
      if (activity === 'idle' && (await hasChildStartedAfter(ctx.pid, ps.mtimeMs))) {
        activity = 'working';
      }
      return {
        state: activity,
        lastEvent: activity === 'working' ? 'turn' : null,
      };
    } catch {
      return null;
    }
  },
  forget(pid) {
    matches.delete(pid);
    cached.delete(pid);
    rescans.delete(pid);
  },
};
