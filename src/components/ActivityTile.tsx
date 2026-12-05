import React from 'react';
import { Text } from 'ink';
import { Tile } from './Tile.js';
import {
  LABEL_W, TOTAL_W, activityCells, cellsFor, hourAxis, levelFor, levelThresholds,
  type Level, type SlotCell,
} from '../lib/activity.js';
import { fmtTokens } from '../lib/agents.js';
import { HIVE_EMPTY, HIVE_FULL } from '../lib/graph.js';
import { COLOR_THEME, resolveColor, type Theme } from '../lib/theme.js';
import type { DayQuarters } from '../lib/usage-db.js';

interface Props {
  width: number;
  height: number;
  /** tokens per 15 minutes for the last 7 days, oldest first, ending today */
  week: DayQuarters[];
  /** history recording is on (SQLite available) */
  enabled: boolean;
  /** past transcripts are still being imported */
  importing?: boolean;
  selected?: boolean;
  num?: number;
  theme?: Theme;
}

type Style = 'future' | 'now' | Level;
const styleOf = (c: Pick<SlotCell, 'level' | 'now' | 'future'>): Style => (c.future ? 'future' : c.now ? 'now' : c.level);

/** A run of identical cells as one span: hollow for no usage, filled and
 *  brighter by level, the current cell in the accent colour. */
function Run({ style, n, level, theme }: { style: Style; n: number; level: Level; theme: Theme }) {
  if (style === 'future') return <Text>{' '.repeat(n)}</Text>;
  if (style === 'now') return <Text bold color={resolveColor(theme, 'accent')}>{(level ? HIVE_FULL : HIVE_EMPTY).repeat(n)}</Text>;
  if (style === 0) return <Text color={resolveColor(theme, 'muted')}>{HIVE_EMPTY.repeat(n)}</Text>;
  return (
    <Text color={resolveColor(theme, style === 1 ? 'muted' : 'activity')} dimColor={style === 2} bold={style === 4}>
      {HIVE_FULL.repeat(n)}
    </Text>
  );
}

/** Connected row of hexagons: consecutive cells with the same look share a span. */
function HexRow({ cells, theme }: { cells: Array<Pick<SlotCell, 'level' | 'now' | 'future'>>; theme: Theme }) {
  const runs: Array<{ style: Style; level: Level; n: number }> = [];
  for (const c of cells) {
    const style = styleOf(c);
    const prev = runs[runs.length - 1];
    if (prev && prev.style === style) prev.n++;
    else runs.push({ style, level: c.level, n: 1 });
  }
  return <>{runs.map((r, i) => <Run key={i} style={r.style} n={r.n} level={r.level} theme={theme} />)}</>;
}

const weekday = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short' });
const dayTotal = (d: DayQuarters) => d.q.reduce((a, b) => a + b, 0);

/**
 * Agent activity: the last 7 days as a dense hive — one connected row of
 * hexagons per day (today at the bottom), each hexagon a slice of the day
 * sized so the row fills the tile, brighter for more tokens; each day's
 * total on the right. Short tiles fall back to one row for the whole week.
 */
export function ActivityTile({ width, height, week, enabled, importing = false, selected, num, theme = COLOR_THEME }: Props) {
  const inner = width - 4;
  const rowsAvail = height - 2;
  const total = week.reduce((a, d) => a + dayTotal(d), 0);
  const suffix = importing ? ' · importing…' : '';
  const title = `Agent activity · 7d${total > 0 ? ` · ${fmtTokens(total)}` : ''}${suffix}`;
  const tile = (children: React.ReactNode) => (
    <Tile title={title} id="activity" num={num} theme={theme} width={width} height={height} selected={selected}>
      {children}
    </Tile>
  );

  if (!enabled) return tile(<Text dimColor wrap="truncate-end">history off — needs Node 22.5+</Text>);
  if (!week.length) return tile(<Text dimColor wrap="truncate-end">reading history…</Text>);

  // short tile: the week as one connected row, each day an equal stretch
  if (rowsAvail < 7) {
    const daily = week.map(dayTotal);
    const th = levelThresholds(daily);
    const per = Math.max(1, Math.floor(inner / week.length));
    const cells = daily.flatMap((v, i) =>
      Array.from({ length: per }, () => ({ level: levelFor(v, th), now: i === daily.length - 1, future: false })));
    return tile(
      <>
        <Text wrap="truncate-end"><HexRow cells={cells} theme={theme} /></Text>
        {rowsAvail >= 2 && (
          <Text dimColor wrap="truncate-end">
            {week.map((d, i) => (i === week.length - 1 ? 'Today' : weekday(d.start)).slice(0, Math.max(1, per - 1)).padEnd(per)).join('')}
          </Text>
        )}
      </>
    );
  }

  const { cells, totals } = cellsFor(inner);
  const grid = activityCells(week, cells);
  const last = week.length - 1;
  return tile(
    <>
      {rowsAvail >= 8 && (
        <Text dimColor wrap="truncate-end">
          {hourAxis(cells, LABEL_W + cells)}
          {totals ? 'tokens'.padStart(TOTAL_W) : ''}
        </Text>
      )}
      {grid.map((row, r) => {
        const t = dayTotal(week[r]);
        const today = r === last;
        return (
          <Text key={week[r].start} wrap="truncate-end">
            <Text color={today ? resolveColor(theme, 'accent') : undefined} dimColor={!today} bold={today}>
              {(today ? 'Tod' : weekday(week[r].start)).padEnd(LABEL_W)}
            </Text>
            <HexRow cells={row} theme={theme} />
            {totals && <Text dimColor={t === 0}>{(t > 0 ? fmtTokens(t) : '—').padStart(TOTAL_W)}</Text>}
          </Text>
        );
      })}
      {rowsAvail >= 9 && (
        <Text dimColor wrap="truncate-end">
          {`${''.padEnd(LABEL_W)}${Math.round((24 * 60) / cells)} min per hex · less `}
          <Run style={0} n={1} level={0} theme={theme} />
          <Run style={1} n={1} level={1} theme={theme} />
          <Run style={2} n={1} level={2} theme={theme} />
          <Run style={3} n={1} level={3} theme={theme} />
          <Run style={4} n={1} level={4} theme={theme} />
          {' more'}
        </Text>
      )}
    </>
  );
}
