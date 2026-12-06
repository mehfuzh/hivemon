/** Movable-tile layout: eight fixed slots, tiles can be swapped between them.
 *
 * Slot geometry (matches Dashboard):
 *   0: top-left (large)      1: top-right upper
 *   2: top-right lower       3: mid-left
 *   4: mid-right             5: bottom-left (Processes)
 *   6: bottom-right (Network)
 *   7: right column between 4 and 6 (Activity)
 */

export type TileId = 'cpu' | 'gpu' | 'mem' | 'net' | 'disk' | 'proc' | 'agents' | 'activity';
export type Dir = 'up' | 'down' | 'left' | 'right';

// Agents is tile #1: sessions get the large top-left slot by default.
// 1 Agents, 2 CPU, 3 GPU, 4 Agent activity (wide, mid-left: the 7-day grid
// fits it exactly), 5 Disk, 6 Processes, 7 Network, 8 Memory.
export const DEFAULT_LAYOUT: TileId[] = ['agents', 'cpu', 'gpu', 'activity', 'disk', 'proc', 'net', 'mem'];
export const SLOT_COUNT = DEFAULT_LAYOUT.length;

export interface TileState {
  /** slot index -> tile occupying it */
  layout: TileId[];
  /** currently selected slot; -1 when nothing is selected (the start) */
  sel: number;
  /** tiles turned off (Ctrl+1..8); they keep their slot in the layout, but
   *  are not drawn — neighbouring tiles take over their space */
  hidden?: TileId[];
}

/** Human-readable tile names, for placeholders and hints. */
export const TILE_NAMES: Record<TileId, string> = {
  cpu: 'CPU', gpu: 'GPU', mem: 'Memory', net: 'Network', disk: 'Disk', proc: 'Processes',
  agents: 'Agents', activity: 'Agent activity',
};

/** Spatial neighbours of each slot; null = no slot in that direction.
 *  The right column of the lower half stacks 4 (Disk), 7 (Activity) and
 *  6 (Network); the bottom row is split 5 (Processes) ↔ 6 (Network). */
const NEIGHBORS: Record<Dir, (number | null)[]> = {
  //      0     1     2     3     4     5     6     7
  up:    [null, null, 1,    0,    2,    3,    7,    4],
  down:  [3,    2,    4,    5,    7,    null, null, 6],
  left:  [null, 0,    0,    null, 3,    null, 5,    3],
  right: [1,    null, null, 4,    null, 6,    null, null],
};

/** Swap the selected tile with its neighbour in `dir`; selection follows it.
 *  Returns the same state when there is no neighbour (edge of the grid). */
export function moveTile(state: TileState, dir: Dir): TileState {
  const target = NEIGHBORS[dir][state.sel];
  if (target == null) return state;
  const layout = state.layout.slice();
  [layout[state.sel], layout[target]] = [layout[target], layout[state.sel]];
  return { ...state, layout, sel: target };
}

/** Toggle the tile occupying `slot` on/off (Ctrl+1..8, slot is 0-based).
 *  The tile keeps its slot either way; hidden tiles vanish and their
 *  neighbours grow into the freed space until it is toggled back on. */
export function toggleTile(state: TileState, slot: number): TileState {
  const id = state.layout[slot];
  if (!id) return state;
  const hidden = state.hidden ?? [];
  return {
    ...state,
    hidden: hidden.includes(id) ? hidden.filter((t) => t !== id) : [...hidden, id],
  };
}

/** Cycle the selection through the slots (Tab / Shift+Tab); from no
 *  selection, Tab picks the first slot and Shift+Tab the last. */
export function cycleSelection(state: TileState, backwards = false): TileState {
  if (state.sel < 0) return { ...state, sel: backwards ? SLOT_COUNT - 1 : 0 };
  const step = backwards ? SLOT_COUNT - 1 : 1;
  return { ...state, sel: (state.sel + step) % SLOT_COUNT };
}

/** How a tile wants to be sized when stacked in a column. `want` > 0 is a
 *  compact tile that needs about that many rows (GPU, Memory, Disk) and can
 *  shrink to `min`; `want` 0 is flexible and shares what is left (at least
 *  `min`, default FLEX_MIN), at most `max` rows when given (beyond that it
 *  would only draw blank rows). */
export interface StackItem {
  want: number;
  min?: number;
  max?: number;
  /** a compact tile that takes rows left over once flexible tiles are full
   *  (a chart that just gets taller) */
  grow?: boolean;
  /** share of the spare rows among uncapped flexible tiles (default 1) */
  weight?: number;
}

/** A flexible tile needs this many rows (one line plus the border) to show. */
export const FLEX_MIN = 3;

/**
 * Split `total` rows between tiles stacked in one column, top to bottom.
 * Compact tiles get what they want; flexible tiles share the rest (capped
 * ones first take up to `max`, the uncapped ones get the remainder, else
 * compact tiles marked `grow` share it). When
 * the column is short, compact tiles shrink to their minimum, then flexible
 * tiles step aside (height 0), then compact tiles are dropped from the
 * bottom. Any rows nobody can use go to the last tile shown. The result
 * always sums to `total` (or to 0 when nothing fits).
 */
export function stackHeights(items: StackItem[], total: number): number[] {
  const h = items.map((it) => Math.max(0, it.want));
  const flex = items.map((_, i) => i).filter((i) => items[i].want <= 0);
  const flexMin = (i: number) => items[i].min ?? FLEX_MIN;
  const flexNeed = flex.reduce((a, i) => a + flexMin(i), 0);
  let spare = total - h.reduce((a, b) => a + b, 0) - flexNeed;
  // short: squeeze compact tiles toward their minimum, top first
  for (let i = 0; i < h.length && spare < 0; i++) {
    if (!h[i]) continue;
    const cut = Math.min(h[i] - Math.min(h[i], items[i].min ?? h[i]), -spare);
    h[i] -= cut;
    spare += cut;
  }
  if (spare < 0) {
    // still short: flexible tiles step aside, then compact ones from the bottom
    spare += flexNeed;
    for (let i = h.length - 1; i >= 0 && spare < 0; i--) {
      if (!h[i]) continue;
      spare += h[i];
      h[i] = 0;
    }
  } else {
    for (const i of flex) h[i] = flexMin(i);
    // capped flexible tiles grow to their cap, the rest share what is left
    for (const i of flex) {
      const cap = items[i].max;
      if (cap == null) continue;
      const add = Math.min(Math.max(0, cap - h[i]), spare);
      h[i] += add;
      spare -= add;
    }
    let open = flex.filter((i) => items[i].max == null);
    if (!open.length) open = items.map((_, i) => i).filter((i) => items[i].grow && h[i] > 0);
    // split by weight; rounding leftovers go to the heaviest tile
    const w = (i: number) => items[i].weight ?? 1;
    const totalW = open.reduce((a, i) => a + w(i), 0);
    const pool = spare;
    for (const i of open) {
      const add = Math.floor((pool * w(i)) / totalW);
      h[i] += add;
      spare -= add;
    }
    if (open.length && spare > 0) {
      const heaviest = open.reduce((a, i) => (w(i) > w(a) ? i : a), open[0]);
      h[heaviest] += spare;
      spare = 0;
    }
  }
  // rows nobody could use: the last tile shown takes them
  const last = h.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0).pop();
  if (last != null) h[last] += spare;
  return h;
}
