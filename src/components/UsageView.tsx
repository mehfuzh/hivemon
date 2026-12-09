import React from 'react';
import { Box, Text } from 'ink';
import { Tile } from './Tile.js';
import { KIND_SLOT, fmtCost, fmtTokens, shortModel, type AgentKind } from '../lib/agents.js';
import { barChart, hiveBar, spark } from '../lib/graph.js';
import { COLOR_THEME, resolveColor, type ColorSlot, type Theme } from '../lib/theme.js';
import { USAGE_RANGES, type BreakdownRow, type UsageRange, type UsageReport } from '../lib/usage-db.js';

interface Props {
  columns: number;
  rows: number;
  range: UsageRange;
  report: UsageReport | null;
  enabled: boolean;
  file: string | null;
  theme?: Theme;
}

const RANGE_LABEL: Record<UsageRange, string> = { '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days' };

/** 3h 12m · 45m · <1m */
export function fmtDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return seconds > 0 ? '<1m' : '—';
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** Axis label for a bucket start: hour for 24h, weekday for 7d, m/d for 30d. */
export function bucketLabel(range: UsageRange, start: number): string {
  const d = new Date(start);
  if (range === '24h') return String(d.getHours()).padStart(2, '0');
  if (range === '7d') return d.toLocaleDateString('en-US', { weekday: 'short' });
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** One label line under the chart: labels placed at their column, skipping
 *  any that would collide with the previous one. */
export function axisLine(labels: string[], colW: number, width: number, every = 1): string {
  const line = Array<string>(width).fill(' ');
  let free = 0;
  labels.forEach((label, i) => {
    if (i % every !== 0) return;
    const x = i * colW;
    if (x < free || x + label.length > width) return;
    for (let c = 0; c < label.length; c++) line[x + c] = label[c];
    free = x + label.length + 1;
  });
  return line.join('');
}

/** Repeat each value colW times, so a sparkline lines up with the bars. */
const stretch = (values: number[], colW: number): number[] =>
  values.flatMap((v) => Array<number>(Math.max(1, colW)).fill(v));

const kindSlot = (name: string): ColorSlot | undefined =>
  name in KIND_SLOT ? KIND_SLOT[name as AgentKind] : undefined;

export function UsageView({ columns, rows, range, report, enabled, file, theme = COLOR_THEME }: Props) {
  const header = (
    <Box height={1} justifyContent="space-between" paddingX={1}>
      <Text bold color={resolveColor(theme, 'brand')}>hivemon · usage · {RANGE_LABEL[range]}</Text>
      <Text wrap="truncate-end">
        {USAGE_RANGES.map((r, i) => (
          <Text key={r} color={r === range ? resolveColor(theme, 'accent') : undefined} bold={r === range} dimColor={r !== range}>
            {`[${i + 1}] ${r}  `}
          </Text>
        ))}
      </Text>
    </Box>
  );
  const footer = (
    <Box height={1} paddingX={1}>
      <Text dimColor wrap="truncate-end">
        u / esc back · 1 2 3 or ←→ range · q quit{file ? ` · history: ${file.replace(process.env.HOME ?? '\u0000', '~')}` : ''}
      </Text>
    </Box>
  );

  if (!enabled || !report) {
    const lines = !enabled
      ? [
          'Usage history is off.',
          process.env.HIVEMON_HISTORY
            ? 'HIVEMON_HISTORY is set to turn it off.'
            : `It needs Node 22.5+ (built-in SQLite); this is Node ${process.versions.node}.`,
        ]
      : ['Reading usage history…'];
    return (
      <Box flexDirection="column" width={columns} height={rows}>
        {header}
        <Tile title="Usage" id="agents" theme={theme} width={columns} height={rows - 2}>
          {lines.map((l, i) => <Text key={i} dimColor={i > 0}>{l}</Text>)}
        </Tile>
        {footer}
      </Box>
    );
  }

  const { series } = report;
  const inner = columns - 4;
  const midH = Math.max(7, Math.floor(rows * 0.3));
  const machH = 5;
  const chartH = Math.max(6, rows - 2 - midH - machH);

  // ---- tokens over time
  const peakLabel = fmtTokens(Math.max(0, ...series.map((p) => p.tokens)));
  const gutter = Math.max(6, peakLabel.length + 3);
  const plotW = Math.max(10, inner - gutter);
  const plotH = Math.max(2, chartH - 3); // title border, bottom border, axis row
  const tokens = series.map((p) => p.tokens);
  const total = tokens.reduce((a, b) => a + b, 0);
  const peak = Math.max(0, ...tokens);
  const peakAt = tokens.indexOf(peak);
  const { rows: plot, colW } = barChart(tokens, plotW, plotH, 0, theme.glyphs);
  const labels = series.map((p) => bucketLabel(range, p.start));
  const every = range === '24h' ? (colW >= 3 ? 3 : 6) : range === '7d' ? 1 : (colW >= 3 ? 3 : 7);
  const chartTitle = total > 0
    ? `Tokens · ${fmtTokens(total)} total · peak ${fmtTokens(peak)} (${range === '24h' ? `${labels[peakAt]}:00` : labels[peakAt]})${report.totalCost >= 0.005 ? ` · ${fmtCost(report.totalCost)}` : ''}`
    : 'Tokens';

  // ---- breakdown tables
  const halfW = Math.floor(columns / 2);
  const showCost = report.totalCost >= 0.005;
  const table = (rowsIn: BreakdownRow[], width: number, byKind: boolean) => {
    const w = width - 4;
    const maxRows = Math.max(1, midH - 3);
    const top = Math.max(1, ...rowsIn.map((r) => r.tokens));
    // names get what the columns leave (the model table has no WORKING column)
    const nameW = Math.max(8, Math.min(18, w - (byKind ? 30 : 21)));
    const barW = Math.max(3, w - nameW - 8 - 1 - (byKind ? 9 : 0) - (showCost ? 8 : 0) - 5);
    const head = 'NAME'.padEnd(nameW) + 'TOKENS'.padStart(8) + ' ' + ''.padEnd(barW)
      + (byKind ? 'WORKING'.padStart(9) : '') + (showCost ? 'COST'.padStart(8) : '') + 'SESS'.padStart(5);
    if (!rowsIn.length) return [<Text key="none" dimColor>no agent usage in this range yet</Text>];
    return [
      <Text key="h" dimColor wrap="truncate-end">{head}</Text>,
      ...rowsIn.slice(0, maxRows).map((r) => {
        const name = byKind ? r.name : shortModel(r.name) || '—';
        const nm = name.length > nameW - 1 ? name.slice(0, nameW - 2) + '…' : name;
        return (
          <Text key={r.name} wrap="truncate-end">
            <Text color={resolveColor(theme, byKind ? kindSlot(r.name) : undefined)}>{nm.padEnd(nameW)}</Text>
            {fmtTokens(r.tokens).padStart(8)}{' '}
            <Text color={resolveColor(theme, byKind ? kindSlot(r.name) ?? 'ok' : 'ok')}>{hiveBar((r.tokens / top) * 100, barW)}</Text>
            {byKind ? fmtDuration(r.workingS ?? 0).padStart(9) : ''}
            {showCost ? (r.priced ? fmtCost(r.cost) : '—').padStart(8) : ''}
            {String(r.sessions).padStart(5)}
          </Text>
        );
      }),
    ];
  };

  // ---- machine load, aligned under the bars
  const cpu = series.map((p) => p.cpu ?? 0);
  const mem = series.map((p) => p.mem ?? 0);
  const avg = (xs: Array<number | null>) => {
    const v = xs.filter((x): x is number => x != null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const cpuAvg = avg(series.map((p) => p.cpu));
  const memAvg = avg(series.map((p) => p.mem));
  const t = report.totals;
  const since = report.since ? new Date(report.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null;

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      {header}
      <Tile title={chartTitle} id="agents" theme={theme} width={columns} height={chartH}>
        {plot.map((line, i) => (
          <Text key={i} wrap="truncate-end">
            <Text dimColor>{(i === 0 ? fmtTokens(peak) : i === plot.length - 1 ? '0' : '').padStart(gutter - 2)} │</Text>
            <Text color={resolveColor(theme, 'ok')}>{line}</Text>
          </Text>
        ))}
        <Text dimColor wrap="truncate-end">{''.padStart(gutter)}{axisLine(labels, colW, plotW, every)}</Text>
      </Tile>
      <Box height={midH}>
        <Tile title="By agent" id="agents" theme={theme} width={halfW} height={midH}>
          {table(report.byKind, halfW, true)}
        </Tile>
        <Tile title="By model" id="gpu" theme={theme} width={columns - halfW} height={midH}>
          {table(report.byModel, columns - halfW, false)}
        </Tile>
      </Box>
      <Tile title={`Machine · avg cpu ${cpuAvg ?? '—'}% · mem ${memAvg ?? '—'}%`} id="cpu" theme={theme} width={columns} height={machH}>
        <Text wrap="truncate-end">
          <Text dimColor>{'cpu'.padStart(gutter - 2)} │</Text>
          <Text color={resolveColor(theme, 'cpu')}>{spark(stretch(cpu, colW), Math.min(plotW, cpu.length * colW), 100, theme.glyphs)}</Text>
        </Text>
        <Text wrap="truncate-end">
          <Text dimColor>{'mem'.padStart(gutter - 2)} │</Text>
          <Text color={resolveColor(theme, 'mem')}>{spark(stretch(mem, colW), Math.min(plotW, mem.length * colW), 100, theme.glyphs)}</Text>
        </Text>
        <Text dimColor wrap="truncate-end">
          {'tokens'.padStart(gutter - 2)} │ today {fmtTokens(t.today)} · 7d {fmtTokens(t.week)} · 30d {fmtTokens(t.month)} · all {fmtTokens(t.all)}{since ? ` · since ${since}` : ''}
        </Text>
      </Tile>
      {footer}
    </Box>
  );
}
