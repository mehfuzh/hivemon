import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCodexRollout, START_TOLERANCE_MS } from '../../src/lib/collectors/codex.js';

const HOME = fileURLToPath(new URL('../fixtures/codex', import.meta.url));
const SESSIONS = path.join(HOME, 'sessions');
const FILE = path.join(
  SESSIONS, '2026/12/21', 'rollout-2026-12-21T13-21-51-01a299d6-a6e5-7be2-9e95-2453ca182fea.jsonl'
);
// session_meta's own payload timestamp — not the line's write time (18:50)
const START = Date.parse('2026-12-21T18:21:51.254Z');
const CWD = '/work/hivemon';

const metaLine = (id: string, cwd: string, ts: string): string =>
  JSON.stringify({ timestamp: ts, ordinal: 0, type: 'session_meta', payload: { session_id: id, cwd, timestamp: ts } });

async function tmpSessions(t: { after(fn: () => Promise<void>): void }): Promise<{ root: string; day: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hivemon-codex-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const day = path.join(root, '2026', '12', '21');
  await mkdir(day, { recursive: true });
  return { root, day };
}

test('findCodexRollout: matches the fixture by start time and cwd', async () => {
  const hit = await findCodexRollout(CWD, START, SESSIONS);
  assert.equal(hit?.file, FILE);
  assert.equal(hit?.sessionId, '01a299d6-a6e5-7be2-9e95-2453ca182fea');
  assert.equal(hit?.startedAt, START);
  // a process start a touch before the meta line still matches
  assert.equal((await findCodexRollout(CWD, START - 5_000, SESSIONS))?.file, FILE);
});

test('findCodexRollout: wrong cwd, missing dir or a later process finds nothing', async () => {
  assert.equal(await findCodexRollout('/elsewhere', START, SESSIONS), null);
  assert.equal(await findCodexRollout(CWD, START, path.join(HOME, 'nope')), null);
  // a process started well after this rollout: it belongs to an older session
  assert.equal(await findCodexRollout(CWD, START + START_TOLERANCE_MS + 1, SESSIONS), null);
  // coarse ps start times inside the tolerance still match
  assert.equal((await findCodexRollout(CWD, START + START_TOLERANCE_MS - 1, SESSIONS))?.file, FILE);
});

test('findCodexRollout: only the newest few files are considered', async (t) => {
  const { root, day } = await tmpSessions(t);
  // an older rollout that would match, buried under 10 newer ones of another cwd
  const old = path.join(day, 'rollout-2026-12-21T09-00-00-old.jsonl');
  await writeFile(old, metaLine('old', CWD, '2026-12-21T18:21:51.254Z') + '\n');
  for (let i = 0; i < 10; i++) {
    const f = path.join(day, `rollout-2026-12-21T10-00-${String(i).padStart(2, '0')}-new.jsonl`);
    await writeFile(f, metaLine(`new-${i}`, '/other', '2026-12-21T19:00:00.000Z') + '\n');
  }
  assert.equal(await findCodexRollout(CWD, START, root, 10), null);
  assert.equal((await findCodexRollout(CWD, START, root, 11))?.file, old);
});

test('findCodexRollout: closest start wins among rollouts of the same cwd', async (t) => {
  const { root, day } = await tmpSessions(t);
  const earlier = path.join(day, 'rollout-2026-12-21T09-00-00-a.jsonl');
  const later = path.join(day, 'rollout-2026-12-21T10-40-00-b.jsonl');
  await writeFile(earlier, metaLine('a', CWD, '2026-12-21T18:21:51.254Z') + '\n');
  await writeFile(later, metaLine('b', CWD, '2026-12-21T18:40:00.000Z') + '\n');
  const hit = await findCodexRollout(CWD, Date.parse('2026-12-21T18:40:00.000Z'), root);
  assert.equal(hit?.file, later);
  assert.equal(hit?.sessionId, 'b');
});

test('findCodexRollout: reads only the first line; torn or empty headers are skipped', async (t) => {
  const { root, day } = await tmpSessions(t);
  const first = (await readFile(FILE, 'utf8')).split('\n')[0];
  const good = path.join(day, 'rollout-2026-12-21T13-21-51-good.jsonl');
  // a huge torn tail after the header: never parsed, so the match still works
  await writeFile(good, first + '\n' + '{{{ torn'.repeat(100_000));
  await writeFile(path.join(day, 'rollout-2026-12-21T14-00-00-torn.jsonl'), '{"timestamp":');
  await writeFile(path.join(day, 'rollout-2026-12-21T14-30-00-empty.jsonl'), '');
  const hit = await findCodexRollout(CWD, START, root);
  assert.equal(hit?.file, good);
  assert.equal(hit?.sessionId, '01a299d6-a6e5-7be2-9e95-2453ca182fea');
});
