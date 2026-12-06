import { COLOR_THEME, UNICODE_GLYPHS, slotColor, type ThemeColor, type ColorSlot, type Glyphs } from './theme.js';

/** Single-row sparkline. max=0 means auto-scale to the data. */
export function spark(values: number[], width: number, max = 100, glyphs: Glyphs = UNICODE_GLYPHS): string {
  if (width <= 0) return '';
  const vals = values.slice(-width);
  const m = Math.max(max, ...vals, 1);
  const ramp = glyphs.ramp;
  const s = vals
    .map((v) => ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor((v / m) * ramp.length)))])
    .join('');
  return s.padStart(width, ' ');
}

/** Animated pseudo-3D wave graph: solid front bars with a receding back
 *  wall shifted up and right for depth. The wall ripples with `phase`
 *  (radians) — callers animate by advancing it. max=0 auto-scales.
 *  Returns `height` rows of `width` chars; height 1 degrades to a sparkline. */
export function wave3d(
  values: number[],
  width: number,
  height: number,
  phase = 0,
  max = 100,
  glyphs: Glyphs = UNICODE_GLYPHS
): string[] {
  if (width <= 0 || height <= 0) return [];
  const depth = height >= 4 ? 2 : height >= 2 ? 1 : 0;
  const frontH = height - depth;
  const vals = values.slice(-width).map((v) => Math.max(0, v));
  const m = Math.max(max, ...vals, 1);
  const padded: number[] = [...Array<string>(width - vals.length).fill('0'), ...vals].map(Number);
  const grid = Array.from({ length: height }, () => Array<string>(width).fill(' '));

  // back wall first — front bars are drawn over it (occlusion)
  for (let x = 0; x + depth < width; x++) {
    const fh = Math.min(1, padded[x] / m) * frontH;
    if (fh <= 0) continue;
    const ripple = 0.35 * Math.sin(phase + x * 0.45);
    const bh = Math.max(0.2, Math.min(frontH, fh * 0.85 + ripple));
    const cells = Math.ceil(bh);
    for (let r = 0; r < cells; r++) {
      const y = height - 1 - depth - r;
      if (y < 0) break;
      grid[y][x + depth] = r === cells - 1 ? glyphs.wall[1] : glyphs.wall[0];
    }
  }
  // front bars
  for (let x = 0; x < width; x++) {
    const fh = Math.min(1, padded[x] / m) * frontH;
    const full = Math.floor(fh);
    for (let r = 0; r < full; r++) grid[height - 1 - r][x] = glyphs.full;
    const frac = fh - full;
    if (frac > 0) grid[height - 1 - full][x] = glyphs.ramp[Math.min(glyphs.ramp.length - 1, Math.floor(frac * glyphs.ramp.length))];
  }
  return grid.map((row) => row.join(''));
}

/** Vertical bar chart, one column group per value, scaled to the largest
 *  value (or `max` when given). Each value gets an equal share of `width`
 *  (a one-char gap between bars when there is room); the top cell of each
 *  bar uses the ramp for sub-cell precision. A value above zero always
 *  shows at least the lowest ramp glyph, so small days stay visible.
 *  Returns `height` rows of exactly `width` chars, plus the column width. */
export function barChart(
  values: number[],
  width: number,
  height: number,
  max = 0,
  glyphs: Glyphs = UNICODE_GLYPHS
): { rows: string[]; colW: number } {
  if (width <= 0 || height <= 0 || values.length === 0) return { rows: [], colW: 0 };
  const vals = values.length > width ? values.slice(-width) : values;
  const colW = Math.max(1, Math.floor(width / vals.length));
  const barW = colW >= 3 ? colW - 1 : colW;
  const m = Math.max(max, ...vals, 0);
  const grid = Array.from({ length: height }, () => Array<string>(width).fill(' '));
  vals.forEach((raw, i) => {
    const v = Math.max(0, raw);
    let h = m > 0 ? (v / m) * height : 0;
    if (v > 0 && h < 1 / glyphs.ramp.length) h = 1 / glyphs.ramp.length;
    const full = Math.floor(h);
    const frac = h - full;
    for (let c = 0; c < barW; c++) {
      const x = i * colW + c;
      if (x >= width) break;
      for (let r = 0; r < full && r < height; r++) grid[height - 1 - r][x] = glyphs.full;
      if (frac > 0 && full < height) {
        grid[height - 1 - full][x] = glyphs.ramp[Math.min(glyphs.ramp.length - 1, Math.max(0, Math.ceil(frac * glyphs.ramp.length) - 1))];
      }
    }
  });
  return { rows: grid.map((r) => r.join('')), colW };
}

export function bar(percent: number, width: number, glyphs: Glyphs = UNICODE_GLYPHS): string {
  if (width <= 0) return '';
  const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
  return glyphs.full.repeat(filled) + glyphs.empty.repeat(width - filled);
}

/** Honeycomb ("hive") bar: filled cells ⬢, empty cells ⬡. Used by the CPU tile. */
export const HIVE_FULL = '⬢';
export const HIVE_EMPTY = '⬡';

export function hiveBar(percent: number, width: number): string {
  if (width <= 0) return '';
  const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
  return HIVE_FULL.repeat(filled) + HIVE_EMPTY.repeat(width - filled);
}

/** Semantic slot for a load percentage — the theme picks the actual colour. */
export function loadSlot(percent: number): ColorSlot {
  return percent < 60 ? 'ok' : percent < 85 ? 'warn' : 'crit';
}

/** Slot for a process's CPU share; undefined leaves it in the default colour. */
export function cpuSlot(cpu: number): ColorSlot | undefined {
  return cpu > 50 ? 'crit' : cpu > 20 ? 'warn' : undefined;
}

/** Terminal colour for a load percentage under the default colour theme. */
export function loadColor(percent: number): ThemeColor {
  return slotColor(COLOR_THEME, loadSlot(percent));
}
