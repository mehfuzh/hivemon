import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, SLOT_COUNT, moveTile, cycleSelection, stackHeights, toggleTile, type TileState } from '../src/lib/layout.js';

const initial = (): TileState => ({ layout: [...DEFAULT_LAYOUT], sel: 0 });

test('default layout: Agents, CPU, GPU, Agent activity, Disk, Processes, Network, Memory', () => {
  assert.equal(DEFAULT_LAYOUT.length, SLOT_COUNT);
  assert.deepEqual(DEFAULT_LAYOUT, ['agents', 'cpu', 'gpu', 'activity', 'disk', 'proc', 'net', 'mem']);
});

test('move right swaps Agents with CPU and selection follows', () => {
  const s = moveTile(initial(), 'right');
  assert.equal(s.layout[0], 'cpu');
  assert.equal(s.layout[1], 'agents');
  assert.equal(s.sel, 1);
});

test('move down from top-left swaps with mid-left', () => {
  const s = moveTile(initial(), 'down');
  assert.equal(s.layout[0], 'activity');
  assert.equal(s.layout[3], 'agents');
  assert.equal(s.sel, 3);
});

test('moves at the grid edge are no-ops', () => {
  const s = initial();
  assert.equal(moveTile(s, 'up'), s);
  assert.equal(moveTile(s, 'left'), s);
  assert.equal(moveTile({ layout: [...DEFAULT_LAYOUT], sel: 5 }, 'down').layout[5], 'proc');
});

test('moving out and back restores the original arrangement', () => {
  const s = moveTile(moveTile(initial(), 'right'), 'left');
  assert.deepEqual(s.layout, DEFAULT_LAYOUT);
  assert.equal(s.sel, 0);
});

test('move does not mutate the input state', () => {
  const s = initial();
  moveTile(s, 'down');
  assert.deepEqual(s.layout, DEFAULT_LAYOUT);
  assert.equal(s.sel, 0);
});

test('up/down chain through the right column', () => {
  // cpu(1) -> gpu(2) -> disk(4) -> mem(7) -> net(6) -> up -> back to mem(7)
  let s = moveTile({ layout: [...DEFAULT_LAYOUT], sel: 1 }, 'down');
  assert.equal(s.sel, 2);
  s = moveTile(s, 'down');
  assert.equal(s.sel, 4);
  s = moveTile(s, 'down');
  assert.equal(s.sel, 7);
  s = moveTile(s, 'down');
  assert.equal(s.sel, 6);
  s = moveTile(s, 'up');
  assert.equal(s.sel, 7);
  s = moveTile(s, 'up');
  assert.equal(s.sel, 4);
});

test('the split bottom row swaps left/right between Processes and Network', () => {
  let s = moveTile({ layout: [...DEFAULT_LAYOUT], sel: 5 }, 'right');
  assert.equal(s.sel, 6);
  assert.equal(s.layout[6], 'proc');
  assert.equal(s.layout[5], 'net');
  s = moveTile(s, 'left');
  assert.deepEqual(s.layout, DEFAULT_LAYOUT);
  assert.equal(s.sel, 5);
});

test('cycleSelection wraps forwards and backwards', () => {
  let s = initial();
  for (let i = 0; i < SLOT_COUNT; i++) s = cycleSelection(s);
  assert.equal(s.sel, 0);
  assert.equal(cycleSelection(initial(), true).sel, SLOT_COUNT - 1);
});

test('toggleTile hides and shows the tile in a slot', () => {
  let s = toggleTile(initial(), 1); // Ctrl+2 -> cpu off
  assert.deepEqual(s.hidden, ['cpu']);
  assert.deepEqual(s.layout, DEFAULT_LAYOUT); // slot is kept
  s = toggleTile(s, 1);
  assert.deepEqual(s.hidden, []);
});

test('hidden follows the tile when it moves, and moving preserves hidden', () => {
  let s = toggleTile(initial(), 0); // agents off
  s = moveTile(s, 'right'); // agents now in slot 1
  assert.deepEqual(s.hidden, ['agents']);
  s = toggleTile(s, 1); // Ctrl+2 turns the (moved) agents back on
  assert.deepEqual(s.hidden, []);
});

test('toggleTile ignores out-of-range slots and does not mutate', () => {
  const s = initial();
  assert.equal(toggleTile(s, 8), s);
  assert.equal(toggleTile(s, -1), s);
  toggleTile(s, 0);
  assert.equal(s.hidden, undefined);
});

test('stackHeights: compact tiles get their rows, flexible ones share the rest', () => {
  // Disk 5, Memory 6, Network flexible
  assert.deepEqual(stackHeights([{ want: 5, min: 5 }, { want: 6, min: 4 }, { want: 0 }], 26), [5, 6, 15]);
  // CPU flexible on top, GPU compact below
  assert.deepEqual(stackHeights([{ want: 0 }, { want: 5, min: 4 }], 18), [13, 5]);
});

test('stackHeights: capped flexible tiles stop at max, the rest goes to uncapped ones', () => {
  assert.deepEqual(stackHeights([{ want: 0, max: 11 }, { want: 0 }], 30), [11, 19]);
  // nothing uncapped: the last tile shown takes the spare rows
  assert.deepEqual(stackHeights([{ want: 5 }, { want: 0, max: 11 }], 20), [5, 15]);
});

test('stackHeights: short columns squeeze compact tiles, then flexible ones step aside', () => {
  // 5 + 4 (Memory squeezed) + 3 (Network) = 12
  assert.deepEqual(stackHeights([{ want: 5, min: 5 }, { want: 6, min: 4 }, { want: 0 }], 12), [5, 4, 3]);
  // no room for Network: it steps aside, Memory takes the leftover
  assert.deepEqual(stackHeights([{ want: 5, min: 5 }, { want: 6, min: 4 }, { want: 0 }], 10), [5, 5, 0]);
  const h = stackHeights([{ want: 5, min: 5 }, { want: 6, min: 4 }], 7);
  assert.deepEqual(h, [7, 0]);
});

test('stackHeights: leftover rows go to growable compact tiles, not the last tile', () => {
  // CPU capped at 17, GPU grows, Disk/Memory/Network compact
  const h = stackHeights([{ want: 0, max: 17 }, { want: 6, min: 5, grow: true }, { want: 5 }, { want: 6 }, { want: 6 }], 43);
  assert.deepEqual(h, [17, 9, 5, 6, 6]);
});

test('stackHeights: uncapped flexible tiles split spare rows by weight', () => {
  // Agents (weight 3, min 6), Activity capped at 11, Processes (weight 2)
  const items = [{ want: 0, min: 6, weight: 3 }, { want: 0, max: 11 }, { want: 0, min: 5, weight: 2 }];
  assert.deepEqual(stackHeights(items, 32), [12, 11, 9]);
  // taller terminal: both grow, Agents more
  assert.deepEqual(stackHeights(items, 52), [24, 11, 17]);
});

test('no tile is selected at start; Tab picks the first, Shift+Tab the last', () => {
  const none: TileState = { layout: DEFAULT_LAYOUT, sel: -1 };
  assert.equal(cycleSelection(none).sel, 0);
  assert.equal(cycleSelection(none, true).sel, SLOT_COUNT - 1);
  assert.equal(moveTile(none, 'down'), none); // arrows do nothing until something is selected
});
