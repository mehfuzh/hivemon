import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCodexRollout, parseCodexRollout, START_TOLERANCE_MS } from '../../src/lib/collectors/codex.js';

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

// --- rollout parsing ---

const LINES = readFileSync(FILE, 'utf8').split('\n');
/** the fixture up to and including line n (1-based) */
const through = (n: number): string => LINES.slice(0, n).join('\n');
const LAST_TS = Date.parse('2026-12-21T18:54:03.121Z'); // fixture's final task_complete

test('parseCodexRollout: the whole fixture ends idle, with model, tokens and session id', () => {
  const s = parseCodexRollout(through(101))!;
  assert.equal(s.state, 'idle');
  assert.equal(s.lastEvent, null);
  assert.equal(s.model, 'gpt-6-luna');
  assert.equal(s.tokens, 202373); // last token_count's cumulative total, not a sum
  assert.equal(s.sessionId, '01a299d6-a6e5-7be2-9e95-2453ca182fea');
  assert.equal(s.lastActivityAt, LAST_TS);
  assert.equal(s.blockedSince, null);
});

test('parseCodexRollout: task_started is working, task_complete and turn_aborted are idle', () => {
  // codex is silent while a command runs: an open turn stays working however
  // long ago it started — only task_complete/turn_aborted end it
  assert.equal(parseCodexRollout(through(2))?.state, 'working');
  const working = parseCodexRollout(through(15))!;
  assert.equal(working.state, 'working');
  assert.equal(working.lastEvent, 'turn');
  assert.equal(parseCodexRollout(through(63))?.state, 'idle');
  assert.equal(parseCodexRollout(through(84))?.state, 'idle'); // turn_aborted ends it too
  // tokens track the latest token_count, not the final one
  assert.equal(parseCodexRollout(through(20))?.tokens, 12076);
});

test('parseCodexRollout: an escalated exec with no output yet is blocked, since the call', () => {
  const callTs = Date.parse('2026-12-21T18:50:36.390Z'); // line 44
  const s = parseCodexRollout(through(45))!;
  assert.equal(s.state, 'blocked');
  assert.equal(s.lastEvent, 'approval:exec');
  assert.equal(s.blockedSince, callTs);
  // its output (line 46) answers the ask: back to working
  const after = parseCodexRollout(through(46))!;
  assert.equal(after.state, 'working');
  assert.equal(after.blockedSince, null);
  // the second escalation (line 78) blocks too, until the abort clears it
  const s2 = parseCodexRollout(through(80))!;
  assert.equal(s2.state, 'blocked');
  assert.equal(s2.blockedSince, Date.parse('2026-12-21T18:53:23.306Z'));
  assert.equal(parseCodexRollout(through(84))?.blockedSince, null);
});

test('parseCodexRollout: escalated calls only block when the reviewer is the user', () => {
  // the fixture is compact JSON — flip the flag whatever the spacing
  const auto = through(45).replace(/"approvals_reviewer":\s*"user"/g, '"approvals_reviewer":"auto_review"');
  const s = parseCodexRollout(auto)!;
  assert.equal(s.state, 'working');
  assert.equal(s.blockedSince, null);
});

test('parseCodexRollout: torn lines are skipped; empty input is null', () => {
  const torn = parseCodexRollout(through(101) + '\n{"timestamp":"20')!;
  assert.equal(torn.state, 'idle');
  assert.equal(torn.tokens, 202373);
  assert.equal(parseCodexRollout(''), null);
  assert.equal(parseCodexRollout('\n \n'), null);
});
