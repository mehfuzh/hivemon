import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BELL_GAP_MS, checkBell, initialBellState, soundSetting } from '../src/lib/alert.js';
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

test('soundSetting: bell by default, off with --no-sound or HIVEMON_SOUND=0', () => {
  assert.deepEqual(soundSetting([], {}, 'darwin'), { kind: 'bell' });
  assert.deepEqual(soundSetting(['--no-sound'], { HIVEMON_SOUND: 'Glass' }, 'darwin'), { kind: 'off' });
  for (const v of ['0', 'off', 'false', 'no', 'OFF']) {
    assert.deepEqual(soundSetting([], { HIVEMON_SOUND: v }, 'darwin'), { kind: 'off' });
  }
  for (const v of ['1', 'on', 'true', 'bell']) {
    assert.deepEqual(soundSetting([], { HIVEMON_SOUND: v }, 'darwin'), { kind: 'bell' });
  }
});

test('soundSetting: HIVEMON_SOUND=Glass plays the macOS system sound', () => {
  const has = (f: string) => f === '/System/Library/Sounds/Glass.aiff';
  assert.deepEqual(soundSetting([], { HIVEMON_SOUND: 'Glass' }, 'darwin', has),
    { kind: 'file', file: '/System/Library/Sounds/Glass.aiff' });
});

test('soundSetting: a path to a sound file plays that file', () => {
  const has = (f: string) => f === '/tmp/ding.aiff';
  assert.deepEqual(soundSetting([], { HIVEMON_SOUND: '/tmp/ding.aiff' }, 'darwin', has),
    { kind: 'file', file: '/tmp/ding.aiff' });
});

test('soundSetting: falls back to the bell off macOS or when the sound is missing', () => {
  const has = () => true;
  assert.deepEqual(soundSetting([], { HIVEMON_SOUND: 'Glass' }, 'linux', has), { kind: 'bell' });
  assert.deepEqual(soundSetting([], { HIVEMON_SOUND: 'Glass' }, 'win32', has), { kind: 'bell' });
  assert.deepEqual(soundSetting([], { HIVEMON_SOUND: '/nope.aiff' }, 'darwin', () => false), { kind: 'bell' });
});
