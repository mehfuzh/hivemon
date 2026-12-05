import React from 'react';
import { Text } from 'ink';
import type { GpuStats } from '../lib/stats.js';
import { Tile } from './Tile.js';
import { barChart, loadSlot } from '../lib/graph.js';
import { fmtBytes, padPct } from '../lib/format.js';
import { COLOR_THEME, resolveColor, type Theme } from '../lib/theme.js';

interface Props {
  width: number;
  height: number;
  gpu: GpuStats;
  history: number[];
  selected?: boolean;
  /** slot number shown in the title (Ctrl+N toggles the tile) */
  num?: number;
  /** animation phase in radians; advance it to move the wave */
  phase?: number;
  theme?: Theme;
}

/** Split a chart row into runs of blank (idle) and drawn cells. */
function runs(row: string): Array<{ idle: boolean; n: number; text: string }> {
  const out: Array<{ idle: boolean; n: number; text: string }> = [];
  for (const ch of row) {
    const idle = ch === ' ';
    const last = out[out.length - 1];
    if (last && last.idle === idle) { last.n++; last.text += ch; }
    else out.push({ idle, n: 1, text: ch });
  }
  return out;
}

/**
 * GPU utilization over time: current load and the GPU name, a bar chart of
 * the last samples (one column per second, newest on the right) with a time
 * axis, average and peak over the window shown, and VRAM when known.
 */
export function GpuTile({ width, height, gpu, history, selected, num, theme = COLOR_THEME }: Props) {
  const inner = Math.max(1, width - 4);
  const vram = gpu.vramTotal != null && gpu.vramUsed != null;
  // border 2 + header + axis (+ VRAM): the chart gets the rest, at least 1 row
  const chartH = Math.max(1, height - 4 - (vram ? 1 : 0));
  const shownVals = history.slice(-inner);
  const avg = shownVals.length ? shownVals.reduce((a, b) => a + b, 0) / shownVals.length : 0;
  const peak = shownVals.length ? Math.max(...shownVals) : 0;
  // newest sample at the right edge: pad the left while history fills up
  const padded = [...Array<number>(Math.max(0, inner - shownVals.length)).fill(0), ...shownVals];
  const chart = barChart(padded, inner, chartH, 100, theme.glyphs).rows;
  const secs = shownVals.length;
  const axisL = secs > 1 ? `-${secs}s` : '';
  const axis = axisL + 'now'.padStart(Math.max(0, inner - axisL.length));
  const slot = loadSlot(gpu.util ?? 0);

  return (
    <Tile title="GPU" id="gpu" num={num} theme={theme} width={width} height={height} selected={selected}>
      <Text wrap="truncate-end">
        {gpu.util != null && (
          <Text color={resolveColor(theme, slot)} bold>{padPct(gpu.util)}% </Text>
        )}
        {gpu.name}
        {gpu.util != null && secs > 1 && (
          <Text dimColor>{` · avg ${Math.round(avg)}% · peak ${Math.round(peak)}%`}</Text>
        )}
      </Text>
      {gpu.util != null ? (
        <>
          {chart.map((row, i) => (
            <Text key={i} wrap="truncate-end">
              {i < chart.length - 1
                ? <Text color={resolveColor(theme, loadSlot(peak))}>{row}</Text>
                // bottom row: idle seconds as a dim dotted baseline, so an
                // idle GPU still reads as a time track rather than a blank
                : runs(row).map((r, k) => r.idle
                  ? <Text key={k} color={resolveColor(theme, 'muted')}>{'·'.repeat(r.n)}</Text>
                  : <Text key={k} color={resolveColor(theme, loadSlot(peak))}>{r.text}</Text>)}
            </Text>
          ))}
          <Text dimColor wrap="truncate-end">{axis}</Text>
        </>
      ) : (
        <Text dimColor>utilization unavailable</Text>
      )}
      {vram && (
        <Text wrap="truncate-end">
          VRAM {fmtBytes(gpu.vramUsed!)} / {fmtBytes(gpu.vramTotal!)}
        </Text>
      )}
    </Tile>
  );
}
