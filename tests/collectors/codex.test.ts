import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  codexCollector,
  findCodexRollout,
  findResumedRollout,
  OPEN_TOLERANCE_MS,
  parseCodexRollout,
  RESCAN_IDLE_MS,
  START_TOLERANCE_MS,
} from '../../src/lib/collectors/codex.js';
import { processCwd, processStartMs } from '../../src/lib/collectors/base.js';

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

async function tmpSessions(t: { after(fn: () => Promise<void>): void }): Promise<{ home: string; root: string; day: string }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'hivemon-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  // a real CODEX_HOME layout: the sessions dir sits under the home
  const root = path.join(home, 'sessions');
  const day = path.join(root, '2026', '12', '21');
  await mkdir(day, { recursive: true });
  return { home, root, day };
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

test('findCodexRollout: newest start wins among rollouts of the same cwd', async (t) => {
  const { root, day } = await tmpSessions(t);
  const earlier = path.join(day, 'rollout-2026-12-21T09-00-00-a.jsonl');
  const later = path.join(day, 'rollout-2026-12-21T10-40-00-b.jsonl');
  await writeFile(earlier, metaLine('a', CWD, '2026-12-21T18:21:51.254Z') + '\n');
  await writeFile(later, metaLine('b', CWD, '2026-12-21T18:40:00.000Z') + '\n');
  // the process start matches the earlier rollout exactly, but /new's later
  // rollout is the live session: newest wins over closest
  const hit = await findCodexRollout(CWD, START, root);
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

// --- collector: following /new ---

const evt = (type: string, ts: string): string =>
  JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type } });

test('codexCollector: an idle session follows a newer rollout, re-checked at most every 30s', async (t) => {
  const { home, day } = await tmpSessions(t);
  // this test process stands in for codex: its real cwd and start time
  const cwd = await processCwd(process.pid);
  const start = await processStartMs(process.pid);
  assert.ok(cwd);
  assert.ok(start !== null);
  const tsA = new Date(start + 1_000).toISOString();
  const tsB = new Date(start + 2_000).toISOString();
  const a = path.join(day, 'rollout-2026-12-21T10-00-00-a.jsonl');
  await writeFile(a, metaLine('a', cwd, tsA) + '\n' + evt('task_started', tsA) + '\n' + evt('task_complete', tsA) + '\n');
  const ctx = { pid: process.pid, command: 'codex', env: { CODEX_HOME: home }, now: Date.now() };
  t.after(() => codexCollector.forget(process.pid));
  const first = await codexCollector.snapshot(ctx);
  assert.equal(first?.state, 'idle');
  assert.equal(first?.sessionId, 'a');
  // /new: a newer rollout appears for the same process
  const b = path.join(day, 'rollout-2026-12-21T11-00-00-b.jsonl');
  await writeFile(b, metaLine('b', cwd, tsB) + '\n');
  // too soon to look again: still the old rollout
  assert.equal((await codexCollector.snapshot({ ...ctx, now: ctx.now + RESCAN_IDLE_MS - 1 }))?.sessionId, 'a');
  // once the interval passes, the newer rollout wins
  const next = await codexCollector.snapshot({ ...ctx, now: ctx.now + RESCAN_IDLE_MS });
  assert.equal(next?.sessionId, 'b');
  assert.equal(next?.state, 'idle');
});

test('codexCollector: two pids in one folder keep their own rollouts', async (t) => {
  const { home, day } = await tmpSessions(t);
  // the process that spawned this test stands in for an older codex: it
  // started earlier and shares our cwd, which is what makes rollouts
  // cross-matchable between the two pids
  const older = process.ppid;
  const cwdOld = await processCwd(older);
  const startOld = await processStartMs(older);
  const cwdNew = await processCwd(process.pid);
  const startNew = await processStartMs(process.pid);
  assert.ok(cwdOld && cwdNew);
  assert.ok(startOld !== null && startNew !== null);
  assert.equal(cwdOld, cwdNew);
  const tsA = new Date(startOld + 1_000).toISOString();
  const tsB = new Date(Math.max(startOld, startNew) + 2_000).toISOString();
  const idle = (id: string, cwd: string, ts: string): string =>
    metaLine(id, cwd, ts) + '\n' + evt('task_started', ts) + '\n' + evt('task_complete', ts) + '\n';
  const a = path.join(day, 'rollout-2026-12-21T10-00-00-a.jsonl');
  await writeFile(a, idle('a', cwdOld, tsA));
  const env = { CODEX_HOME: home };
  const now = Date.now();
  t.after(() => { codexCollector.forget(older); codexCollector.forget(process.pid); });
  const first = await codexCollector.snapshot({ pid: older, command: 'codex', env, now });
  assert.equal(first?.sessionId, 'a');
  assert.equal(first?.state, 'idle');
  // a second codex process in the same folder claims the newer rollout
  const b = path.join(day, 'rollout-2026-12-21T11-00-00-b.jsonl');
  await writeFile(b, idle('b', cwdNew, tsB));
  const second = await codexCollector.snapshot({ pid: process.pid, command: 'codex', env, now });
  assert.equal(second?.sessionId, 'b');
  // the older process's idle re-check must not steal the newer pid's rollout
  const again = await codexCollector.snapshot({ pid: older, command: 'codex', env, now: now + RESCAN_IDLE_MS });
  assert.equal(again?.sessionId, 'a');
  assert.equal(again?.state, 'idle');
});

test('codexCollector: appended bytes are folded incrementally; a torn tail waits, a shrink restarts', async (t) => {
  const { home, day } = await tmpSessions(t);
  const cwd = await processCwd(process.pid);
  const start = await processStartMs(process.pid);
  assert.ok(cwd);
  assert.ok(start !== null);
  const ts = new Date(start + 1_000).toISOString();
  const a = path.join(day, 'rollout-2026-12-21T10-00-00-a.jsonl');
  await writeFile(a, metaLine('a', cwd, ts) + '\n' + evt('task_started', ts) + '\n');
  const ctx = { pid: process.pid, command: 'codex', env: { CODEX_HOME: home }, now: Date.now() };
  t.after(() => codexCollector.forget(process.pid));
  const first = await codexCollector.snapshot(ctx);
  assert.equal(first?.state, 'working');
  assert.equal(first?.tokens, 0);
  // append a token_count plus the start of a torn line: the new tokens
  // fold onto the kept state (working comes from bytes read earlier)
  const tokenCount = JSON.stringify({
    timestamp: ts, type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1234 } } },
  });
  const complete = evt('task_complete', ts);
  await appendFile(a, tokenCount + '\n' + complete.slice(0, 20));
  const second = await codexCollector.snapshot(ctx);
  assert.equal(second?.tokens, 1234);
  assert.equal(second?.state, 'working'); // torn tail held back
  // the rest of the line arrives: now the turn closes
  await appendFile(a, complete.slice(20) + '\n');
  const third = await codexCollector.snapshot(ctx);
  assert.equal(third?.state, 'idle');
  assert.equal(third?.tokens, 1234);
  // the file shrinks (rewritten from scratch): parse starts over
  await writeFile(a, metaLine('a', cwd, ts) + '\n');
  const fourth = await codexCollector.snapshot(ctx);
  assert.equal(fourth?.sessionId, 'a');
  assert.equal(fourth?.state, 'idle');
  assert.equal(fourth?.tokens, 0);
});

// --- resumed sessions ---

/** A thread's reference file, touched at `ms` as codex does when a TUI opens it. */
async function touchRef(home: string, id: string, ms: number): Promise<string> {
  const refs = path.join(home, 'tui-thread-reference-capabilities');
  await mkdir(refs, { recursive: true });
  const ref = path.join(refs, id);
  await writeFile(ref, '');
  await utimes(ref, new Date(ms), new Date(ms));
  return ref;
}

test('findResumedRollout: the thread opened when the process started names its old rollout', async (t) => {
  const { home, day } = await tmpSessions(t);
  const thread = '01a2be6f-40f2-7f60-80e4-20f0755bd436';
  const resumed = path.join(day, `rollout-2026-12-21T09-00-00-${thread}.jsonl`);
  await writeFile(resumed, metaLine(thread, CWD, '2026-12-21T09:00:00.000Z') + '\n');
  const start = Date.parse('2026-12-21T12:00:00.000Z'); // resumed hours later
  await touchRef(home, thread, start + 400);
  // the normal match skips it: its session_meta is older than the process
  assert.equal(await findCodexRollout(CWD, start, path.join(home, 'sessions')), null);
  const hit = await findResumedRollout(home, CWD, start);
  assert.equal(hit?.file, resumed);
  assert.equal(hit?.sessionId, thread);
  assert.equal(hit?.startedAt, Date.parse('2026-12-21T09:00:00.000Z'));
  // another process already holds it
  assert.equal(await findResumedRollout(home, CWD, start, new Set([resumed])), null);
  // opened too long before or after this process started
  assert.equal(await findResumedRollout(home, CWD, start + OPEN_TOLERANCE_MS + 1_000), null);
  assert.equal(await findResumedRollout(home, CWD, start - OPEN_TOLERANCE_MS - 1_000), null);
});

test('findResumedRollout: a new thread with no rollout yet, or no reference folder, finds nothing', async (t) => {
  const { home } = await tmpSessions(t);
  const start = Date.parse('2026-12-21T12:00:00.000Z');
  assert.equal(await findResumedRollout(home, CWD, start), null);
  await touchRef(home, '01a2bf00-0000-7000-8000-000000000000', start);
  assert.equal(await findResumedRollout(home, CWD, start), null);
});

test('findResumedRollout: a thread from another folder is never matched', async (t) => {
  const { home, day } = await tmpSessions(t);
  const start = Date.parse('2026-12-21T12:00:00.000Z');
  const here = 'aaaaaaaa-0000-7000-8000-000000000001';
  const there = 'bbbbbbbb-0000-7000-8000-000000000002';
  await writeFile(path.join(day, `rollout-2026-12-21T09-00-00-${there}.jsonl`), metaLine(there, '/elsewhere', '2026-12-21T09:00:00.000Z') + '\n');
  await touchRef(home, there, start); // opened right at the start, but elsewhere
  assert.equal(await findResumedRollout(home, CWD, start), null);
  await writeFile(path.join(day, `rollout-2026-12-21T08-00-00-${here}.jsonl`), metaLine(here, CWD, '2026-12-21T08:00:00.000Z') + '\n');
  await touchRef(home, here, start + 2_000);
  assert.equal((await findResumedRollout(home, CWD, start))?.sessionId, here);
});

test('codexCollector: a resumed session shows its old rollout and follows what it appends', async (t) => {
  const { home, day } = await tmpSessions(t);
  // this test process stands in for `codex resume`: its own cwd and start time
  const cwd = await processCwd(process.pid);
  const start = await processStartMs(process.pid);
  assert.ok(cwd);
  assert.ok(start !== null);
  t.after(() => codexCollector.forget(process.pid));
  const thread = 'cccccccc-0000-7000-8000-000000000003';
  const old = new Date(start - 3_600_000).toISOString();
  const file = path.join(day, `rollout-2026-12-21T07-00-00-${thread}.jsonl`);
  await writeFile(file, metaLine(thread, cwd, old) + '\n' + evt('task_started', old) + '\n' + evt('task_complete', old) + '\n');
  await touchRef(home, thread, start);
  const ctx = { pid: process.pid, command: 'codex', env: { CODEX_HOME: home }, now: Date.now() };
  const first = await codexCollector.snapshot(ctx);
  assert.equal(first?.sessionId, thread);
  assert.equal(first?.state, 'idle');
  // the resumed session's next turn is appended to the same file
  const now = new Date().toISOString();
  await appendFile(file, evt('task_started', now) + '\n');
  assert.equal((await codexCollector.snapshot({ ...ctx, now: Date.now() }))?.state, 'working');
});

test('codexCollector: two pids snapshotted at once never claim the same rollout', async (t) => {
  const { home, day } = await tmpSessions(t);
  // this test process and its parent share a cwd and both started before
  // the rollout, so both would match it
  const cwd = await processCwd(process.pid);
  const parentCwd = await processCwd(process.ppid);
  const start = await processStartMs(process.pid);
  assert.ok(cwd && start !== null);
  if (parentCwd !== cwd) return t.skip('parent runs in another folder');
  t.after(() => { codexCollector.forget(process.pid); codexCollector.forget(process.ppid); });
  const ts = new Date(start + 1_000).toISOString();
  await writeFile(path.join(day, 'rollout-2026-12-21T10-00-00-shared.jsonl'), metaLine('shared', cwd, ts) + '\n');
  const ctx = { command: 'codex', env: { CODEX_HOME: home }, now: Date.now() };
  const [a, b] = await Promise.all([
    codexCollector.snapshot({ ...ctx, pid: process.pid }),
    codexCollector.snapshot({ ...ctx, pid: process.ppid }),
  ]);
  assert.equal([a, b].filter((s) => s?.sessionId === 'shared').length, 1);
});
