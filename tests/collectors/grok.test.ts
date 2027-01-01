import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findGrokSession, GrokJournal, grokTurnState, readGrokSessionInfo } from '../../src/lib/collectors/grok.js';
import { cursorCollector } from '../../src/lib/collectors/cursor.js';
import { processStartMs } from '../../src/lib/collectors/base.js';

const HOME = fileURLToPath(new URL('../fixtures/grok', import.meta.url));
const LOG = fileURLToPath(new URL('../fixtures/grok/logs/unified.jsonl', import.meta.url));
const LINES = readFileSync(LOG, 'utf8').split('\n').filter((l) => l.length > 0);

test('findGrokSession: the four-turn session (pid 4242) and the in-flight session (pid 4243)', async () => {
  const a = await findGrokSession(HOME, 4242);
  assert.equal(a?.session_id, '17226deb-e458-45fb-b317-9d5f9abfd373');
  assert.equal(a?.pid, 4242);
  assert.equal(a?.cwd, '/work/hivemon');

  const b = await findGrokSession(HOME, 4243);
  assert.equal(b?.session_id, 'a3f5d8c1-7b2e-4f6a-9d4c-1e8b5f2a3c7d');
  assert.equal(b?.pid, 4243);
});

test('findGrokSession: an unknown pid is null; a missing home is null without throwing', async () => {
  assert.equal(await findGrokSession(HOME, 1), null);
  assert.equal(await findGrokSession('/this/path/does/not/exist', 4242), null);
});

test('grokTurnState: the four-turn session ends idle — last matching event is turn.complete', () => {
  assert.equal(grokTurnState(LINES, '17226deb-e458-45fb-b317-9d5f9abfd373'), 'idle');
});

test('grokTurnState: the in-flight session is working — last matching event is a phase_transition', () => {
  assert.equal(grokTurnState(LINES, 'a3f5d8c1-7b2e-4f6a-9d4c-1e8b5f2a3c7d'), 'working');
});

test('grokTurnState: an unknown sid is idle; an empty line list is idle', () => {
  assert.equal(grokTurnState(LINES, 'nope'), 'idle');
  assert.equal(grokTurnState([], '17226deb-e458-45fb-b317-9d5f9abfd373'), 'idle');
});

test('grokTurnState: turn.complete wins over earlier phase transitions; other sessions are ignored', () => {
  const lines = [
    JSON.stringify({ sid: 'a', msg: 'turn.phase_transition', ctx: {} }),
    JSON.stringify({ sid: 'b', msg: 'turn.phase_transition', ctx: {} }),
    JSON.stringify({ sid: 'a', msg: 'turn.complete', ctx: { elapsed_ms: 1 } }),
  ];
  // 'a' has a phase_transition followed by turn.complete — the latest matching event is idle
  assert.equal(grokTurnState(lines, 'a'), 'idle');
  // 'b' has only its own phase_transition; 'a's events don't carry over
  assert.equal(grokTurnState(lines, 'b'), 'working');
});

test('grokTurnState: a failed turn, which never logs turn.complete, is idle', () => {
  const ev = (msg: string) => JSON.stringify({ sid: 's1', msg });
  assert.equal(grokTurnState([ev('agent-host live turn started'), ev('agent-host live turn failed')], 's1'), 'idle');
  assert.equal(grokTurnState([ev('agent-host live turn started')], 's1'), 'working');
});

test('GrokJournal: reads only new bytes, holds back a half-written line, restarts on shrink', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-grok-journal-'));
  try {
    const file = path.join(dir, 'unified.jsonl');
    const ev = (sid: string, msg: string) => JSON.stringify({ sid, msg }) + '\n';
    await writeFile(file, ev('a', 'agent-host live turn started'));
    const j = new GrokJournal(file);
    await j.update();
    assert.equal(j.states.get('a'), 'working');
    // A second session's line, then a half-written completion for the first.
    const done = ev('a', 'turn.complete');
    await appendFile(file, ev('b', 'turn.phase_transition') + done.slice(0, 10));
    await j.update();
    assert.equal(j.states.get('b'), 'working');
    assert.equal(j.states.get('a'), 'working');
    await appendFile(file, done.slice(10));
    await j.update();
    assert.equal(j.states.get('a'), 'idle');
    // The log was rotated or truncated: start over.
    await writeFile(file, ev('c', 'agent-host live turn started'));
    await j.update();
    assert.equal(j.states.get('a'), undefined);
    assert.equal(j.states.get('c'), 'working');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cursorCollector: a pid listed by the Grok host reports its session state', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-grok-collect-'));
  try {
    const startedAt = await processStartMs(process.pid);
    assert.ok(startedAt !== null);
    const sessions = (pidStart: number) => JSON.stringify([
      { session_id: 'live', pid: process.pid, pid_start: pidStart * 1000, cwd: '/work/hivemon' },
    ]);
    await mkdir(path.join(dir, 'logs'));
    await writeFile(path.join(dir, 'active_sessions.json'), sessions(startedAt));
    await writeFile(path.join(dir, 'logs', 'unified.jsonl'),
      JSON.stringify({ sid: 'live', msg: 'agent-host live turn started' }) + '\n');
    const env = { GROK_HOME: dir, HOME: path.join(dir, 'no-home') };
    const ctx = { pid: process.pid, command: 'cursor-agent', env, now: Date.now() };
    const first = await cursorCollector.snapshot(ctx);
    assert.equal(first?.state, 'working');
    assert.equal(first?.model, undefined);
    assert.equal(first?.tokens, undefined);
    assert.equal(first?.sessionId, 'live');
    await appendFile(path.join(dir, 'logs', 'unified.jsonl'),
      JSON.stringify({ sid: 'live', msg: 'turn.complete' }) + '\n');
    assert.equal((await cursorCollector.snapshot(ctx))?.state, 'idle');
    // A stale entry whose pid now belongs to a process that started later is ignored.
    await writeFile(path.join(dir, 'active_sessions.json'), sessions(startedAt - 60_000));
    assert.equal(await cursorCollector.snapshot(ctx), null);
    cursorCollector.forget(process.pid);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('readGrokSessionInfo: a picked model is kept as is, and missing files leave fields out', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-grok-info-'));
  try {
    assert.deepEqual(await readGrokSessionInfo(dir, 'none'), {});
    const sdir = path.join(dir, 'agent-host', 'sessions', 's1');
    await mkdir(sdir, { recursive: true });
    await writeFile(path.join(sdir, 'grok-session-model'), 'grok-5-code\n');
    assert.deepEqual(await readGrokSessionInfo(dir, 's1'), { model: 'grok-5-code' });
    await writeFile(path.join(sdir, 'usage.json'), '{"session":');
    assert.deepEqual(await readGrokSessionInfo(dir, 's1'), { model: 'grok-5-code' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('readGrokSessionInfo: reads model and tokens from the fixture session folders', async () => {
  // A finished session: "default" is Auto, and tokens are the session total from usage.json.
  assert.deepEqual(await readGrokSessionInfo(HOME, '17226deb-e458-45fb-b317-9d5f9abfd373'),
    { model: 'auto', tokens: 228672 });
  // An open session with a picked model has no usage.json until its first turn ends.
  assert.deepEqual(await readGrokSessionInfo(HOME, 'a3f5d8c1-7b2e-4f6a-9d4c-1e8b5f2a3c7d'),
    { model: 'grok-4.7' });
});

test('cursorCollector: a copy of the fixture home reports state, model and tokens', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-grok-fixture-'));
  try {
    await cp(HOME, dir, { recursive: true });
    const startedAt = await processStartMs(process.pid);
    assert.ok(startedAt !== null);
    // Point the finished fixture session at this test's own pid.
    await writeFile(path.join(dir, 'active_sessions.json'), JSON.stringify([
      { session_id: '17226deb-e458-45fb-b317-9d5f9abfd373', pid: process.pid, pid_start: startedAt * 1000, cwd: '/work/hivemon' },
    ]));
    const env = { GROK_HOME: dir, HOME: path.join(dir, 'no-home') };
    const snap = await cursorCollector.snapshot({ pid: process.pid, command: 'cursor-agent', env, now: Date.now() });
    assert.equal(snap?.state, 'idle');
    assert.equal(snap?.model, 'auto');
    assert.equal(snap?.tokens, 228672);
    assert.equal(snap?.sessionId, '17226deb-e458-45fb-b317-9d5f9abfd373');
    cursorCollector.forget(process.pid);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
