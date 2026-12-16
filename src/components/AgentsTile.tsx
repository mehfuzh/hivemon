import React from 'react';
import { Text } from 'ink';
import { Tile } from './Tile.js';
import {
  KIND_SLOT, STATE_GLYPH, STATE_SLOT, agentsRollup, fmtTokens, scrollStart, shortId, shortModel, stateLabel, telemetryHint,
  type AgentSession,
} from '../lib/agents.js';
import { COLOR_THEME, resolveColor, type Theme } from '../lib/theme.js';
import { AGENT_KINDS, ENABLE_VARS } from '../lib/known-agents.js';

// The AGENT column fits the longest kind name in the registry, so every
// row's later columns line up with the header as the table grows.
const kindW = Math.max(...AGENT_KINDS.map((k) => k.length));

interface Props {
  width: number;
  height: number;
  sessions: AgentSession[];
  /** OTLP receiver port, for the setup hint */
  port: number;
  /** receiver failed to start */
  error?: string | null;
  selected?: boolean;
  /** slot number shown in the title (Ctrl+N toggles the tile) */
  num?: number;
  theme?: Theme;
  /** highlighted row (↑/↓ while the tile is selected), or -1 */
  cursor?: number;
}

/** One row per agent session: status first (Herdr's lesson), tokens second. */
export function AgentsTile({ width, height, sessions, port, error = null, selected, num, theme = COLOR_THEME, cursor = -1 }: Props) {
  const inner = width - 4;
  // fleet rollup in the title: sessions, blocked, cost (only when non-zero),
  // commits/PRs from telemetry
  const summary = agentsRollup(sessions);
  // the list scrolls: header row + border leave height - 3 session rows
  const maxRows = Math.max(1, height - 3);
  const overflow = sessions.length > maxRows;
  const at = cursor >= 0 ? cursor : 0;
  const start = scrollStart(at, maxRows, sessions.length);
  const rows = sessions.slice(start, start + maxRows);
  // position in the title when the list is longer than the tile
  const pos = overflow ? ` · ${selected && cursor >= 0 ? cursor + 1 : `${start + 1}–${start + rows.length}`}/${sessions.length}` : '';
  const title = (summary ? `Agents · ${summary}` : 'Agents') + pos;

  // empty state: "waiting for data" once the shell has the env vars,
  // otherwise show how to turn telemetry on — never a blank tile
  if (!sessions.length) {
    // configured = any registry agent's telemetry switch is on in this shell
    const configured = ENABLE_VARS.some((v) => process.env[v] === '1');
    const hint = error ? [error] : telemetryHint(port, configured);
    return (
      <Tile title={title} id="agents" num={num} theme={theme} width={width} height={height} selected={selected}>
        {hint.slice(0, Math.max(1, height - 2)).map((line, i) => (
          configured && !error
            ? // waiting: the headline stands out, the detail lines stay quiet
              <Text key={i} bold={i === 0} dimColor={i > 0} wrap="truncate-end">
                {i === 0 ? <Text color={resolveColor(theme, 'muted')}>⬡ </Text> : null}{line}
              </Text>
            : <Text key={i} dimColor={i === 0 || configured} color={i === 0 || configured ? undefined : resolveColor(theme, 'muted')} wrap="truncate-end">
                {line}
              </Text>
        ))}
      </Tile>
    );
  }

  // no separate session hive: each row already leads with its own hexagon
  // marker (filled working, hollow idle), so the rows themselves are the
  // hive — a second row of lone hexagons above them just duplicated it
  // glyph(2) + kind(kindW) + id(9) + state(stateW) + tokens(7) plus the two
  // separator spaces are fixed, so the model column takes what is left,
  // capped. The cost column was removed because claude transcripts rarely
  // record it. STATE is 8 wide, and 20 while any session reports its own
  // state, so docent's longest (working·attachments, blocked·turn_failed)
  // fit whole. The width follows which agents are listed, not the labels
  // shown, so the columns stay put as an agent's state changes or the
  // list scrolls. In a narrow tile, once MODEL is down to its 6, STATE
  // gives up columns (down to 8) before TOKENS is cut off.
  const labels = rows.map(stateLabel);
  const reporting = sessions.some((s) => s.stateAt != null);
  const stateW = reporting ? Math.max(8, Math.min(20, inner - (20 + kindW + 6))) : 8;
  const modelW = Math.max(6, Math.min(32, inner - (20 + kindW + stateW)));
  const header = '  ' + 'AGENT'.padEnd(kindW) + ' ' + 'SESSION'.padEnd(9) + 'MODEL'.padEnd(modelW) + ' ' + 'STATE'.padEnd(stateW) + 'TOKENS'.padStart(7);

  return (
    <Tile title={title} id="agents" num={num} theme={theme} width={width} height={height} selected={selected}>
      <Text dimColor wrap="truncate-end">{header}</Text>
        {rows.map((s, i) => {
          const isCursor = selected && start + i === cursor;
          // compact name first; only truly long names get an ellipsis
          const full = s.model ? shortModel(s.model) : '—';
          const model = full.length > modelW ? full.slice(0, modelW - 1) + '…' : full;
          const label = labels[i].length > stateW - 1 ? labels[i].slice(0, stateW - 2) + '…' : labels[i];
          return (
        <Text key={s.id} wrap="truncate-end" inverse={isCursor} bold={isCursor}>
          <Text color={resolveColor(theme, s.state === 'working' ? KIND_SLOT[s.kind] : STATE_SLOT[s.state])}>{STATE_GLYPH[s.state]}</Text>{' '}
          <Text color={resolveColor(theme, KIND_SLOT[s.kind])}>{s.kind.padEnd(kindW)}</Text>{' '}
          {shortId(s.id).padEnd(9)}
            {model.padEnd(modelW)}{' '}
          <Text color={resolveColor(theme, STATE_SLOT[s.state])}>{label.padEnd(stateW)}</Text>
          {fmtTokens(s.tokens).padStart(7)}
        </Text>
          );
        })}
    </Tile>
  );
}
