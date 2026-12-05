import React from 'react';
import { Text } from 'ink';
import type { Systeminformation as SI } from 'systeminformation';
import { Tile } from './Tile.js';
import { Hive, type HiveNode } from './Hive.js';
import { hiveBar, loadSlot } from '../lib/graph.js';
import { hiveRowCount } from '../lib/hive.js';
import { padPct } from '../lib/format.js';
import { COLOR_THEME, resolveColor, type Theme } from '../lib/theme.js';

interface Props {
  width: number;
  height: number;
  brand: string;
  load: SI.CurrentLoadData;
  history: number[];
  selected?: boolean;
  /** slot number shown in the title (Ctrl+N toggles the tile) */
  num?: number;
  /** kept for API compatibility; the hive pulses with live samples instead */
  phase?: number;
  theme?: Theme;
}

/** Tile height that shows every core's bar: border, header, hive rows,
 *  legend, busy line, one row per core and a spare row. */
export function cpuFullHeight(cores: number, width: number): number {
  return 6 + hiveRowCount(cores, Math.max(1, width - 4)) + cores;
}

export function CpuTile({ width, height, brand, load, selected, num, theme = COLOR_THEME }: Props) {
  const inner = width - 4;
  const overall = load.currentLoad;
  const totalCores = load.cpus.length;
  const busyCores = load.cpus.filter((c) => c.load > 50).length;
  const busyPct = totalCores > 0 ? (busyCores / totalCores) * 100 : 0;

  // Datadog-style hive blocks: every core is one hexagon in the hexmap,
  // coloured green/amber/red by its load — the whole CPU at a glance.
  const nodes: HiveNode[] = load.cpus.map((c, i) => ({ key: `c${i}`, load: c.load }));
  // brand + hive first; legend and busy lines only when the tile has room
  const lines = Math.max(1, height - 2);
  const showLegend = lines >= 4;
  const showBusy = lines >= 3;
  // header + overall + legend + busy line = 4 rows, border = 2 (title sits on the border)
  const hiveRows = Math.max(1, Math.min(height - 5 - 4, lines - 1 - (showLegend ? 1 : 0) - (showBusy ? 1 : 0)));
  const rowsNeeded = hiveRowCount(totalCores, inner);
  const showDetail = rowsNeeded <= hiveRows && height - 5 - hiveRows - rowsNeeded > 0;
  const detailCores = showDetail ? Math.min(totalCores, height - 5 - rowsNeeded - 1) : 0;
  const barW = Math.max(4, inner - 10);

  return (
    <Tile title="CPU" id="cpu" num={num} theme={theme} width={width} height={height} selected={selected}>
      <Text wrap="truncate-end">
        {brand}  <Text color={resolveColor(theme, loadSlot(overall))} bold>{padPct(overall)}%</Text>
      </Text>
      <Hive nodes={nodes} width={inner} maxRows={hiveRows} theme={theme} />
      {showLegend && <Text wrap="truncate-end">
        <Text color={resolveColor(theme, 'ok')}>⬢</Text> <Text dimColor>&lt;60 </Text>
        <Text color={resolveColor(theme, 'warn')}>⬢</Text> <Text dimColor>&lt;85 </Text>
        <Text color={resolveColor(theme, 'crit')}>⬢</Text> <Text dimColor>≥85 </Text>
        <Text color={resolveColor(theme, 'muted')}>⬡</Text> <Text dimColor>idle</Text>
      </Text>}
      {showBusy && <Text wrap="truncate-end">
        Busy <Text color={resolveColor(theme, loadSlot(busyPct))}>{busyCores}/{totalCores}</Text>{' '}
        <Text dimColor>cores &gt;50% · {padPct(busyPct)}%</Text>
      </Text>}
      {load.cpus.slice(0, detailCores).map((c, i) => (
        <Text key={i}>
          {`C${i + 1}`.padStart(3)} <Text color={resolveColor(theme, loadSlot(c.load))}>{hiveBar(c.load, barW)}</Text>
          {padPct(c.load)}%
        </Text>
      ))}
    </Tile>
  );
}
