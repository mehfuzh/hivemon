import React, { useEffect, useRef, useState } from 'react';
import os from 'node:os';
import { Box, Text, useApp, useInput } from 'ink';
import { useStats, type History } from './hooks/useStats.js';
import { useTerminalSize } from './hooks/useTerminalSize.js';
import { CpuTile, cpuFullHeight } from './components/CpuTile.js';
import { GpuTile } from './components/GpuTile.js';
import { MemTile } from './components/MemTile.js';
import { NetTile } from './components/NetTile.js';
import { DiskTile } from './components/DiskTile.js';
import { ProcTile } from './components/ProcTile.js';
import { AgentsTile } from './components/AgentsTile.js';
import { ActivityTile } from './components/ActivityTile.js';
import { Splash } from './components/Splash.js';
import { useAgents } from './hooks/useAgents.js';
import { useUsage } from './hooks/useUsage.js';
import { UsageView } from './components/UsageView.js';
import { USAGE_RANGES, type DayQuarters, type UsageRange } from './lib/usage-db.js';
import { BELL, checkBell, initialBellState } from './lib/alert.js';
import { agentCursorIndex, stepAgentCursor, type AgentSession } from './lib/agents.js';
import { fmtUptime } from './lib/format.js';
import { DEFAULT_LAYOUT, moveTile, cycleSelection, stackHeights, toggleTile, type StackItem, type TileId, type TileState, type Dir } from './lib/layout.js';
import { ACTIVITY_FULL_H } from './lib/activity.js';
import type { Meta, Sample } from './lib/stats.js';
import { COLOR_THEME, colorThemeFor, monoThemeFor, nextTheme, resolveColor, type Theme, type ThemeName } from './lib/theme.js';
import { detectBackground, type Background } from './lib/terminal.js';
import { loadSlot } from './lib/graph.js';
import { VERSION } from './lib/version.js';
import { cursorIndex, filterProcs, killProcess, stepCursor, type KillTarget } from './lib/procs.js';

export interface DashboardProps {
  sample: Sample;
  meta: Meta;
  hist: History;
  paused: boolean;
  columns: number;
  rows: number;
  /** slot -> tile assignment; defaults to the standard arrangement */
  layout?: TileId[];
  /** selected slot, or -1 for no selection highlight */
  selected?: number;
  /** tiles turned off (Ctrl+1..8) — removed entirely; neighbours take over the space */
  hidden?: TileId[];
  /** animation phase in radians (kept for compatibility; hives pulse with samples) */
  phase?: number;
  /** display mode (auto/color); the hive style applies in both */
  theme?: Theme;
  /** process filter query (f) */
  procFilter?: string;
  /** filter prompt is open */
  procFiltering?: boolean;
  /** highlighted process row, or -1 */
  procCursor?: number;
  /** process awaiting kill confirmation */
  killTarget?: KillTarget | null;
  /** last kill result line */
  procNotice?: string | null;
  /** agent sessions from OTLP telemetry (Agents tile) */
  agents?: AgentSession[];
  /** OTLP receiver port for the Agents setup hint */
  agentsPort?: number;
  /** OTLP receiver error, if it failed to start */
  agentsError?: string | null;
  /** last 7 days in 15-minute steps, for the Agent activity tile */
  activity?: DayQuarters[];
  /** usage history is recorded (Activity shows "off" otherwise) */
  historyEnabled?: boolean;
  /** past transcripts are still being imported */
  importing?: boolean;
  /** highlighted row in the Agents list, or -1 */
  agentCursor?: number;
}

/** Pure layout: everything the dashboard draws, with no hooks or I/O. */
export function Dashboard({
  sample, meta, hist, paused, columns, rows,
  layout = DEFAULT_LAYOUT, selected = -1, hidden = [], phase = 0, theme = COLOR_THEME,
  procFilter = '', procFiltering = false, procCursor = -1, killTarget = null, procNotice = null,
  agents = [], agentsPort = 4318, agentsError = null,
  activity = [], historyEnabled = false, importing = false, agentCursor = -1,
}: DashboardProps) {
  const leftW = Math.floor(columns * 0.62);
  const rightW = columns - leftW;
  // header + footer take 2 rows; the rest is two independent columns
  const bodyH = Math.max(0, rows - 2);
  const clock = new Date().toLocaleTimeString();

  // New Relic-style cluster health roll-up: every monitored unit is a node.
  const loads: number[] = [
    ...sample.cpu.cpus.map((c) => c.load),
    (sample.mem.total - sample.mem.available) / sample.mem.total * 100,
  ];
  if (sample.gpu.util != null) loads.push(sample.gpu.util);
  if (sample.disk) loads.push(sample.disk.use);
  const healthy = loads.filter((l) => l < 60).length;
  const warning = loads.filter((l) => l >= 60 && l < 85).length;
  const critical = loads.filter((l) => l >= 85).length;

  // turned-off tiles vanish entirely; their space goes to the neighbours
  const off = (slot: number) => hidden.includes(layout[slot]);
  const shown = (slot: number) => !off(slot);
  // two columns, each a stack sized by the tiles in it (not by slot):
  // left 1 / 4 / 6, right 2 / 3 / 5 / 8 / 7, top to bottom
  const LEFT = [0, 3, 5];
  const RIGHT = [1, 2, 4, 7, 6];
  const leftOff = LEFT.every(off);
  const rightOff = RIGHT.every(off);
  const leftColW = rightOff ? columns : leftW;
  const rightColW = leftOff ? columns : rightW;
  const stackItem = (id: TileId, colW: number): StackItem => {
    switch (id) {
      // compact tiles: the rows their lines need
      // GPU's usage chart takes whatever CPU leaves: it just grows taller
      case 'gpu': return { want: sample.gpu.vramTotal != null ? 7 : 6, min: 5, grow: true };
      case 'mem': return { want: sample.mem.swaptotal > 0 ? 6 : 4, min: 4 };
      case 'disk': return { want: 5, min: 5 };
      // Network stays compact: interfaces, rates, totals
      case 'net': return { want: 6, min: 4 };
      // Agents and Processes share the column's spare rows 3:2, so a taller
      // terminal grows both, Agents more; Agents keeps room for a few
      // sessions even on small screens and scrolls past what fits
      case 'agents': return { want: 0, min: AGENT_MIN_H, weight: 3 };
      case 'proc': return { want: 0, min: 5, weight: 2 };
      // the whole 7-day grid (with axis and legend when the column is tall)
      case 'activity': return { want: 0, max: bodyH >= 30 ? ACTIVITY_FULL_H : ACTIVITY_FULL_H - 2 };
      // CPU grows until every core has its own bar
      case 'cpu': return { want: 0, min: 4, max: cpuFullHeight(sample.cpu.cpus.length, colW) };
      default: return { want: 0 };
    }
  };
  const stack = (slots: number[], colW: number): Record<number, number> => {
    const vis = slots.filter(shown);
    const hs = stackHeights(vis.map((s) => stackItem(layout[s], colW)), bodyH);
    return Object.fromEntries(vis.map((s, i) => [s, hs[i]]));
  };
  const leftH = stack(LEFT, leftColW);
  const rightH = stack(RIGHT, rightColW);

  const tile = (slot: number, width: number, height: number) => {
    const isSelected = slot === selected;
    const id = layout[slot];
    if (hidden.includes(id)) return null;
    switch (id) {
      case 'cpu':
        return <CpuTile width={width} height={height} brand={meta.cpuBrand} load={sample.cpu} history={hist.cpu} selected={isSelected} num={slot + 1} phase={phase} theme={theme} />;
      case 'gpu':
        return <GpuTile width={width} height={height} gpu={sample.gpu} history={hist.gpu} selected={isSelected} num={slot + 1} phase={phase} theme={theme} />;
      case 'mem':
        return <MemTile width={width} height={height} mem={sample.mem} selected={isSelected} num={slot + 1} theme={theme} />;
      case 'net':
        return <NetTile width={width} height={height} net={sample.net} netAll={sample.netAll} rxHist={hist.rx} txHist={hist.tx} selected={isSelected} num={slot + 1} phase={phase} theme={theme} />;
      case 'disk':
        return <DiskTile width={width} height={height} disk={sample.disk} fsio={sample.fsio} selected={isSelected} num={slot + 1} theme={theme} />;
      case 'proc':
        return <ProcTile width={width} height={height} procs={sample.procs} selected={isSelected} num={slot + 1} theme={theme} filter={procFilter} filtering={procFiltering} cursor={procCursor} killTarget={killTarget} notice={procNotice} />;
      case 'activity':
        return <ActivityTile width={width} height={height} week={activity} enabled={historyEnabled} importing={importing} selected={isSelected} num={slot + 1} theme={theme} />;
      case 'agents':
        return <AgentsTile width={width} height={height} sessions={agents} port={agentsPort} error={agentsError} selected={isSelected} num={slot + 1} theme={theme} cursor={agentCursor} />;
    }
  };

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box height={1} justifyContent="space-between" paddingX={1}>
          <Text bold color={resolveColor(theme, 'brand')}>
            {`hivemon v${VERSION}`}
          </Text>
      <Text wrap="truncate-end">
        <Text color={resolveColor(theme, 'ok')}>⬢ {healthy}</Text>
        <Text dimColor> healthy  </Text>
        <Text color={resolveColor(theme, 'warn')}>⬢ {warning}</Text>
        <Text dimColor> warning  </Text>
        <Text color={resolveColor(theme, 'crit')}>⬢ {critical}</Text>
        <Text dimColor> critical · {os.hostname()} · up {fmtUptime(os.uptime())}</Text>
        </Text>
        <Text color={paused ? resolveColor(theme, 'warn') : undefined}>
          {paused ? '⏸ PAUSED · ' : ''}{clock}
        </Text>
      </Box>

      {/* two columns; a hidden tile's rows go to the others in its column,
          a hidden column gives the other the full width */}
      <Box height={bodyH}>
        {!leftOff && (
          <Box flexDirection="column" width={leftColW}>
            {LEFT.map((s) => (leftH[s] > 0 ? <React.Fragment key={s}>{tile(s, leftColW, leftH[s])}</React.Fragment> : null))}
          </Box>
        )}
        {!rightOff && (
          <Box flexDirection="column" width={rightColW}>
            {RIGHT.map((s) => (rightH[s] > 0 ? <React.Fragment key={s}>{tile(s, rightColW, rightH[s])}</React.Fragment> : null))}
          </Box>
        )}
      </Box>

      <Box height={1} paddingX={1}>
        <Text dimColor wrap="truncate-end">q quit · u usage · space pause · t theme ({theme.label}) · tab select · ←↑↓→ move (↑↓ scroll lists) · 1-8 tile on/off · f filter · k kill · ⬢ node hive</Text>
      </Box>
    </Box>
  );
}

/** smallest Agents tile: border + header + 3 sessions */
const AGENT_MIN_H = 6;

/** rows PgUp/PgDn move a list cursor */
const PAGE = 10;

export interface AppProps {
  /** display mode chosen on the command line / from HIVEMON_THEME */
  mode?: ThemeName;
  /** detected terminal background; auto mode adapts its slots to it */
  background?: Background;
  /** ring the terminal bell when an agent becomes blocked */
  sound?: boolean;
}

export function App({ mode = 'color', background = 'dark', sound = true }: AppProps) {
  const { exit } = useApp();
  const { sample, meta, hist, paused, setPaused } = useStats(1000);
  const { sessions: agents, port: agentsPort, error: agentsError } = useAgents(paused);
  const { columns, rows } = useTerminalSize();
  // nothing selected at start: no tile border accent, no highlighted agent row; Tab selects
  const [tiles, setTiles] = useState<TileState>({ layout: DEFAULT_LAYOUT, sel: -1 });
  const [themeName, setThemeName] = useState<ThemeName>(mode);
  const [bg, setBg] = useState<Background>(background);
  const [procFilter, setProcFilter] = useState('');
  const [filtering, setFiltering] = useState(false);
  /** pid of the picked process — survives the list re-sorting each sample */
  const [procPid, setProcPid] = useState<number | null>(null);
  const [killTarget, setKillTarget] = useState<KillTarget | null>(null);
  const [procNotice, setProcNotice] = useState<string | null>(null);
  /** id of the picked agent session — survives the list re-sorting */
  const [agentId, setAgentId] = useState<string | null>(null);
  /** startup card: wordmark, version and run info, dismissed after a beat or on any key */
  const [splash, setSplash] = useState(true);
  /** full-screen Usage view (u): history from the local SQLite database */
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageRange, setUsageRange] = useState<UsageRange>('24h');
  const usage = useUsage(agents, sample, paused, usageOpen, usageRange);

  // ring the bell when an agent newly needs you (blocked)
  const bell = useRef(initialBellState());
  useEffect(() => {
    const { state, ring } = checkBell(bell.current, agents, Date.now());
    bell.current = state;
    if (ring && sound && !paused) process.stdout.write(BELL);
  }, [agents, sound, paused]);

  useEffect(() => {
    const id = setTimeout(() => setSplash(false), 1200);
    return () => clearTimeout(id);
  }, []);

  // kill result lines fade after a few seconds
  useEffect(() => {
    if (!procNotice) return;
    const id = setTimeout(() => setProcNotice(null), 4000);
    return () => clearTimeout(id);
  }, [procNotice]);
  // Neither mode paints a background: the terminal keeps its own colour
  // (sepia, white, dark, …). Auto is monochrome — black/white/gray slots
  // matched to that background; color keeps the btop-like hues.
  const theme: Theme = themeName === 'auto'
    ? monoThemeFor(bg)
    : colorThemeFor(bg);

  useInput((input, key) => {
    // any key skips the startup splash
    if (splash) setSplash(false);
    // ↑/↓ walk the filtered list by pid, so the pick survives re-sorts
    const moveCursor = (delta: number) => {
      const list = sample ? filterProcs(sample.procs, procFilter) : [];
      setProcPid(stepCursor(list, procPid, delta));
    };
    // filter prompt: type to filter, ↑/↓ navigate, Enter keeps it, Esc clears it
    if (filtering) {
      if (key.escape) { setProcFilter(''); setFiltering(false); }
      else if (key.return) setFiltering(false);
      else if (key.upArrow || key.downArrow) moveCursor(key.upArrow ? -1 : 1);
      else if (key.backspace || key.delete) setProcFilter((f) => f.slice(0, -1));
      else if (input && !key.ctrl && !key.meta) setProcFilter((f) => f + input);
      return;
    }
    // kill confirmation: y/Enter sends SIGTERM, anything else cancels
    if (killTarget) {
      if (input === 'y' || key.return) {
        setProcNotice(killProcess(killTarget.pid));
        setKillTarget(null);
      } else if (input === 'n' || key.escape || input === 'q') {
        setKillTarget(null);
      }
      return;
    }
    // Usage view is modal: its own keys, then back to the dashboard
    if (usageOpen) {
      if (input === 'u' || key.escape) setUsageOpen(false);
      else if (input === 'q') exit();
      else if (input === ' ') setPaused((p) => !p);
      else if (input === 't') setThemeName((n) => nextTheme(n));
      else if (/^[1-3]$/.test(input)) setUsageRange(USAGE_RANGES[Number(input) - 1]);
      else if (key.leftArrow || key.rightArrow) {
        setUsageRange((r) => {
          const i = USAGE_RANGES.indexOf(r) + (key.rightArrow ? 1 : -1);
          return USAGE_RANGES[(i + USAGE_RANGES.length) % USAGE_RANGES.length];
        });
      }
      return;
    }
    if (input === 'u') { setUsageOpen(true); return; }
    if (input === 'q') exit();
    // Esc backs out (clears the tile selection), it never quits
    if (key.escape) { setTiles((t) => ({ ...t, sel: -1 })); return; }
    if (input === ' ') setPaused((p) => !p);
    if (input === 't') setThemeName((n) => nextTheme(n));
    if (input === 'a') void detectBackground().then((b) => { setBg(b); setThemeName('auto'); });
    // Ctrl+1..8 toggles the tile in that slot. Most terminals send Ctrl+digit
    // as the plain digit, so bare 1..7 works too (the filter prompt above
    // still takes digits as text).
    if (!key.meta && /^[1-8]$/.test(input)) {
      setTiles((t) => toggleTile(t, Number(input) - 1));
      return;
    }
    if (input === 'f') {
      setFiltering(true);
      // filtering needs the Processes tile visible — turn it back on if off
      setTiles((t) => {
        const slot = t.layout.indexOf('proc');
        const next = t.hidden?.includes('proc') ? toggleTile(t, slot) : t;
        return { ...next, sel: slot };
      });
      return;
    }
    const procSelected = tiles.layout[tiles.sel] === 'proc';
    const filtered = sample ? filterProcs(sample.procs, procFilter) : [];
    const cursor = cursorIndex(filtered, procPid);
    if (input === 'k' && procSelected && filtered[cursor]) {
      const p = filtered[cursor];
      setKillTarget({ pid: p.pid, name: p.name });
      return;
    }
    // with Processes or Agents selected, ↑/↓ (PgUp/PgDn by 10) walk the
    // list instead of moving tiles; ←/→ still move the tile
    const step = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -PAGE : key.pageDown ? PAGE : 0;
    if (procSelected && step) {
      moveCursor(step);
      return;
    }
    if (tiles.layout[tiles.sel] === 'agents' && step) {
      setAgentId((id) => stepAgentCursor(agents, id, step));
      return;
    }
    if (key.tab) setTiles((t) => cycleSelection(t, key.shift));
    const dir: Dir | null = key.upArrow ? 'up'
      : key.downArrow ? 'down'
      : key.leftArrow ? 'left'
      : key.rightArrow ? 'right'
      : null;
    if (dir) setTiles((t) => moveTile(t, dir));
  });

  if (splash) return <Splash theme={theme} port={agentsPort} historyFile={usage.enabled ? usage.file : null} />;

  if (columns < 80 || rows < 24) {
    return <Text color={resolveColor(theme, 'crit')}>hivemon needs a terminal of at least 80×24 (got {columns}×{rows})</Text>;
  }
  if (!sample || !meta) {
    return <Text color={resolveColor(theme, 'rx')}>hivemon: collecting stats…</Text>;
  }

  if (usageOpen) {
    return (
      <UsageView
        columns={columns}
        rows={rows}
        range={usageRange}
        report={usage.report}
        enabled={usage.enabled}
        file={usage.file}
        theme={theme}
      />
    );
  }

  const filteredProcs = filterProcs(sample.procs, procFilter);
  const cursor = cursorIndex(filteredProcs, procPid);

  return (
    <Dashboard
      sample={sample}
      meta={meta}
      hist={hist}
      paused={paused}
      columns={columns}
      rows={rows}
      layout={tiles.layout}
      selected={tiles.sel}
        hidden={tiles.hidden}
      theme={theme}
      procFilter={procFilter}
      procFiltering={filtering}
      procCursor={cursor}
      killTarget={killTarget}
      procNotice={procNotice}
      agents={agents}
      agentsPort={agentsPort}
      agentsError={agentsError}
      activity={usage.week}
      historyEnabled={usage.enabled}
      importing={usage.importing}
      agentCursor={agentCursorIndex(agents, agentId)}
    />
  );
}

export default App;
