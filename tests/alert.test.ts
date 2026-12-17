import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BELL_GAP_MS, checkBell, initialBellState, soundEnabled } from '../src/lib/alert.js';
import type { AgentSession } from '../src/lib/agents.js';

const s = (id: string, state: AgentSession['state']) => ({ id, state }) as AgentSession;

test('rings when a session becomes blocked, once', () => {
  let st = initialBellState();
  let r = checkBell(st, [s('a', 'working')], 0);
  assert.equal(r.ring, false);
  r = checkBell(r.state, [s('a', 'blocked')], 1000);
  assert.equal(r.ring, true);
  st = r.state;
  r = checkBell(st, [s('a', 'blocked')], 10_000);
  assert.equal(r.ring, false, 'still blocked: no repeat');
});

test('rings again after the session unblocks and blocks again', () => {
  let r = checkBell(initialBellState(), [s('a', 'blocked')], 0);
  r = checkBell(r.state, [s('a', 'working')], 5000);
  r = checkBell(r.state, [s('a', 'blocked')], 10_000);
  assert.equal(r.ring, true);
});

test('blocks close together ring once', () => {
  let r = checkBell(initialBellState(), [s('a', 'blocked')], 0);
  assert.equal(r.ring, true);
  r = checkBell(r.state, [s('a', 'blocked'), s('b', 'blocked')], BELL_GAP_MS - 1);
  assert.equal(r.ring, false);
  r = checkBell(r.state, [s('a', 'blocked'), s('b', 'blocked'), s('c', 'blocked')], BELL_GAP_MS * 2);
  assert.equal(r.ring, true);
});

test('soundEnabled honours --no-sound and HIVEMON_SOUND', () => {
  assert.equal(soundEnabled([], {}), true);
  assert.equal(soundEnabled(['--no-sound'], {}), false);
  for (const v of ['0', 'off', 'false', 'no', 'OFF']) assert.equal(soundEnabled([], { HIVEMON_SOUND: v }), false);
  assert.equal(soundEnabled([], { HIVEMON_SOUND: '1' }), true);
});
