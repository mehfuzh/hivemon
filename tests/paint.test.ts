import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLEAR_TERMINAL, FramePainter, HIDE_CURSOR, SYNC_END, SYNC_START } from '../src/lib/paint.js';

const frame = (...lines: string[]) => CLEAR_TERMINAL + lines.join('\n');

test('first frame paints in full, inside a sync block', () => {
  const p = new FramePainter();
  const f = frame('a', 'b', 'c');
  assert.equal(p.paint(f, 80, 3), SYNC_START + HIDE_CURSOR + f + SYNC_END);
});

test('an unchanged frame writes nothing', () => {
  const p = new FramePainter();
  p.paint(frame('a', 'b', 'c'), 80, 3);
  assert.equal(p.paint(frame('a', 'b', 'c'), 80, 3), '');
});

test('only changed lines are rewritten, never the whole screen', () => {
  const p = new FramePainter();
  p.paint(frame('a', 'b', 'c'), 80, 3);
  const out = p.paint(frame('a', 'B', 'c'), 80, 3);
  assert.ok(!out.includes(CLEAR_TERMINAL));
  assert.ok(!out.includes('\u001B[2J'));
  // line 2 rewritten, then the last line again to park the cursor at its end
  assert.equal(out, SYNC_START + '\u001B[2;1H\u001B[2KB' + '\u001B[3;1H\u001B[2Kc' + SYNC_END);
});

test('a changed last line is not written twice', () => {
  const p = new FramePainter();
  p.paint(frame('a', 'b', 'c'), 80, 3);
  assert.equal(p.paint(frame('a', 'b', 'C'), 80, 3), SYNC_START + '\u001B[3;1H\u001B[2KC' + SYNC_END);
});

test('a resize repaints in full', () => {
  const p = new FramePainter();
  p.paint(frame('a', 'b', 'c'), 80, 3);
  const f = frame('a', 'b', 'c');
  assert.equal(p.paint(f, 100, 3), SYNC_START + HIDE_CURSOR + f + SYNC_END);
});

test('other writes pass through and force the next frame to repaint in full', () => {
  const p = new FramePainter();
  p.paint(frame('a', 'b', 'c'), 80, 3);
  assert.equal(p.paint('hello', 80, 3), 'hello');
  const f = frame('a', 'b', 'c');
  assert.equal(p.paint(f, 80, 3), SYNC_START + HIDE_CURSOR + f + SYNC_END);
});
