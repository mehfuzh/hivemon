/**
 * Agent activity: the last 7 days as a dense hive. One row per day (today
 * last); each row is a connected run of hexagons spanning the day, every
 * hexagon a slice of time sized so the row fills the tile, brighter for
 * more tokens — when your agents worked, at a glance. Pure: no React, no I/O.
 */
import { QUARTERS, type DayQuarters } from './usage-db.js';

/** 0 = no usage, 1..4 = quartiles of the cells that had usage */
export type Level = 0 | 1 | 2 | 3 | 4;

export interface SlotCell {
  tokens: number;
  level: Level;
  /** the cell containing the current time */
  now: boolean;
  /** later today: drawn blank */
  future: boolean;
  /** the agent kind with the most tokens in this cell, if known */
  kind?: string;
}

/** Add one step's per-kind tokens into a running tally. */
export function addKinds(into: Record<string, number>, from?: Record<string, number>): Record<string, number> {
  if (from) for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
  return into;
}

/** The kind with the most tokens (ties: first seen); undefined when empty. */
export function topKind(tally: Record<string, number>): string | undefined {
  let best: string | undefined;
  for (const [k, v] of Object.entries(tally)) if (v > 0 && (best == null || v > tally[best])) best = k;
  return best;
}

/** Quartile thresholds of the non-zero values (like GitHub's levels), so a
 *  single huge cell does not flatten every other one to the lowest level. */
export function levelThresholds(values: number[]): [number, number, number] {
  const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!nz.length) return [0, 0, 0];
  const q = (p: number) => nz[Math.min(nz.length - 1, Math.floor(p * (nz.length - 1)))];
  return [q(0.25), q(0.5), q(0.75)];
}

export function levelFor(v: number, [q1, q2, q3]: [number, number, number]): Level {
  if (!(v > 0)) return 0;
  return v <= q1 ? 1 : v <= q2 ? 2 : v <= q3 ? 3 : 4;
}

/** Tile height that shows the whole grid: border, hour axis, 7 days, legend. */
export const ACTIVITY_FULL_H = 11;

/** Row label width: "Mon " */
export const LABEL_W = 4;
/** Per-day total on the right: " 12.3M" */
export const TOTAL_W = 7;

/** Hexagons per row: everything the label and total columns leave. */
export function cellsFor(inner: number): { cells: number; totals: boolean } {
  const totals = inner - LABEL_W - TOTAL_W >= 12;
  return { cells: Math.max(1, inner - LABEL_W - (totals ? TOTAL_W : 0)), totals };
}

/** The 15-minute steps cell `c` of `cells` covers (at least one). */
const span = (c: number, cells: number): [number, number] => {
  const a = Math.floor((c * QUARTERS) / cells);
  return [a, Math.max(a + 1, Math.floor(((c + 1) * QUARTERS) / cells))];
};

/** `cells` connected cells per day (oldest day first). */
export function activityCells(days: DayQuarters[], cells: number, nowMs = Date.now()): SlotCell[][] {
  const now = new Date(nowMs);
  const nowQ = now.getHours() * 4 + Math.floor(now.getMinutes() / 15);
  const last = days.length - 1;
  const rows = days.map((d, di) => Array.from({ length: cells }, (_, c) => {
    const [a, b] = span(c, cells);
    const tokens = d.q.slice(a, b).reduce((x, y) => x + y, 0);
    const today = di === last;
    const tally: Record<string, number> = {};
    for (let i = a; i < b; i++) addKinds(tally, d.kinds?.[i]);
    return { tokens, level: 0 as Level, now: today && a <= nowQ && nowQ < b, future: today && a > nowQ, kind: topKind(tally) };
  }));
  const th = levelThresholds(rows.flat().filter((c) => !c.future).map((c) => c.tokens));
  for (const c of rows.flat()) c.level = c.future ? 0 : levelFor(c.tokens, th);
  return rows;
}

/** Hour labels above the grid (00 06 12 18, or every 3 hours when wide). */
export function hourAxis(cells: number, width: number): string {
  const line = Array<string>(width).fill(' ');
  const step = cells >= 48 ? 3 : 6;
  let free = 0;
  for (let h = 0; h < 24; h += step) {
    const label = String(h).padStart(2, '0');
    const x = LABEL_W + Math.round((h / 24) * cells);
    if (x < free || x + label.length > width) continue;
    for (let i = 0; i < label.length; i++) line[x + i] = label[i];
    free = x + label.length + 1;
  }
  return line.join('');
}
