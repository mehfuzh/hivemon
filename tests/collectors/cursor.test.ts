import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cursorProjectSlug,
  findCursorTranscript,
  parseCursorTranscript,
} from '../../src/lib/collectors/cursor.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');

test('cursorProjectSlug: collapses non-alphanumeric runs to a single - and trims the ends', () => {
  assert.equal(cursorProjectSlug('/home/dev/src/api'), 'home-dev-src-api');
  // A dot after a slash folds into the same dash.
  assert.equal(cursorProjectSlug('/home/dev/src/.worktrees/app/part-2'), 'home-dev-src-worktrees-app-part-2');
  // Spaces and dots inside names.
  assert.equal(
    cursorProjectSlug('/Users/dev/Library/Application Support/Cursor/Workspaces/17/workspace.json'),
    'Users-dev-Library-Application-Support-Cursor-Workspaces-17-workspace-json',
  );
  assert.equal(cursorProjectSlug('/'), '');
});

const projDir = (home: string, cwd: string) =>
  path.join(home, 'projects', cursorProjectSlug(cwd), 'agent-transcripts');

test('findCursorTranscript: returns null when the project folder is missing or empty, or cwd does not match', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-cursor-empty-'));
  try {
    // no projects dir under home
    assert.equal(await findCursorTranscript(dir, '/home/dev/src/app', NOW), null);
    // projects dir exists for one cwd, but a different cwd has no matching slug
    await mkdir(projDir(dir, '/home/dev/src/app'), { recursive: true });
    await writeFile(path.join(projDir(dir, '/home/dev/src/app'), 'a.txt'), '');
    assert.equal(await findCursorTranscript(dir, '/home/dev/src/elsewhere', NOW), null);
    // right slug but empty agent-transcripts folder
    const empty = await mkdtemp(path.join(tmpdir(), 'hivemon-cursor-empty2-'));
    try {
      await mkdir(projDir(empty, '/home/dev/src/app'), { recursive: true });
      assert.equal(await findCursorTranscript(empty, '/home/dev/src/app', NOW), null);
    } finally { await rm(empty, { recursive: true, force: true }); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('findCursorTranscript: returns the newest transcript born after the process started', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-cursor-fresh-'));
  try {
    const proj = projDir(dir, '/home/dev/src/app');
    await mkdir(proj, { recursive: true });
    const old = path.join(proj, 'old.txt');
    const fresh = path.join(proj, 'fresh.txt');
    await writeFile(old, '');
    // separate the two writes by enough wall time that birthtimeMs of `fresh`
    // is strictly greater than birthtimeMs of `old`, on every platform
    await new Promise((r) => setTimeout(r, 40));
    // File times can trail Date.now() by a clock tick, so start a little early.
    const startedAtMs = Date.now() - 15;
    await writeFile(fresh, '');
    // a non-.txt file with the freshest mtimes is still ignored
    const noise = path.join(proj, 'notes.md');
    await writeFile(noise, '');
    // pin old.txt's mtime before startedAtMs so only fresh.txt qualifies by birthtime
    await utimes(old, new Date(startedAtMs - 1000), new Date(startedAtMs - 1000));
    await utimes(noise, new Date(startedAtMs + 1000), new Date(startedAtMs + 1000));
    assert.equal(await findCursorTranscript(dir, '/home/dev/src/app', startedAtMs), fresh);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('findCursorTranscript: falls back to the latest mtime when no file was born after start', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-cursor-resumed-'));
  try {
    const proj = projDir(dir, '/home/dev/src/app');
    await mkdir(proj, { recursive: true });
    const resumed = path.join(proj, 'resumed.txt');
    await writeFile(resumed, '');
    // startedAtMs is just after the file's real birthtime, so birthtime < cutoff
    // but mtime (set forward past the cutoff) qualifies as the resume fallback.
    const startedAtMs = Date.now() + 1000;
    await utimes(resumed, new Date(startedAtMs + 1000), new Date(startedAtMs + 1000));
    assert.equal(await findCursorTranscript(dir, '/home/dev/src/app', startedAtMs), resumed);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('findCursorTranscript: an old untouched transcript is ignored', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-cursor-stale-'));
  try {
    const proj = projDir(dir, '/home/dev/src/app');
    await mkdir(proj, { recursive: true });
    await writeFile(path.join(proj, 'stale.txt'), '');
    // neither birthtime nor mtime is after startedAtMs (untouched, both at file creation)
    assert.equal(await findCursorTranscript(dir, '/home/dev/src/app', Date.now() + 60_000), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const CURSOR_FIXTURE_HOME = fileURLToPath(
  new URL('../fixtures/cursor', import.meta.url),
);
const TRANSCRIPT_DIR = path.join(
  CURSOR_FIXTURE_HOME,
  'projects',
  'work-hivemon',
  'agent-transcripts',
);
const readFixture = (name: string) => readFile(path.join(TRANSCRIPT_DIR, name), 'utf8');

test('parseCursorTranscript: fixture with a final plain-text assistant reply is idle', async () => {
  const text = await readFixture('00000000-0000-4000-8000-000000000001.txt');
  assert.equal(parseCursorTranscript(text), 'idle');
});

test('parseCursorTranscript: fixture ending in a plain-text assistant summary is idle', async () => {
  const text = await readFixture('00000000-0000-4000-8000-000000000002.txt');
  assert.equal(parseCursorTranscript(text), 'idle');
});

test('parseCursorTranscript: fixture whose last user query has no following assistant reply is working', async () => {
  const text = await readFixture('00000000-0000-4000-8000-000000000003.txt');
  assert.equal(parseCursorTranscript(text), 'working');
});

test('parseCursorTranscript: an assistant block ending on [Tool result] is working', () => {
  const text = [
    'user:',
    '<user_query>',
    'do the thing',
    '</user_query>',
    '',
    'assistant:',
    '[Thinking] ',
    'Calling the shell now.',
    '[Tool call] Shell',
    '  command: echo hi',
    '',
    '[Tool result] Shell',
    '',
  ].join('\n');
  assert.equal(parseCursorTranscript(text), 'working');
});

test('parseCursorTranscript: an empty string is idle', () => {
  assert.equal(parseCursorTranscript(''), 'idle');
});

test('parseCursorTranscript: an assistant block ending on an indented tool-call argument is working', () => {
  const text = [
    'user:',
    '<user_query>',
    'read the file',
    '</user_query>',
    '',
    'assistant:',
    'I\'ll read it now.',
    '[Tool call] Read',
    '  path: /tmp/example.txt',
  ].join('\n');
  assert.equal(parseCursorTranscript(text), 'working');
});
