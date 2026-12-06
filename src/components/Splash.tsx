import React from 'react';
import { homedir } from 'node:os';
import { Box, Text } from 'ink';
import { resolveColor, type Theme } from '../lib/theme.js';
import { VERSION } from '../lib/version.js';

export interface SplashProps {
  /** display theme; the splash takes its colours from it */
  theme: Theme;
  /** loopback port the OTLP receiver listens on */
  port?: number;
  /** history database file, or null when history is off */
  historyFile?: string | null;
}

/** `~/…` for paths under the home folder, so the line stays short. */
const tildify = (p: string): string => {
  const home = homedir();
  return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
};

/**
 * Startup card: a compact wordmark with the version, then what this run is
 * set up with (mode, telemetry port, history, runtime) while the first
 * samples come in. Any key skips it.
 */
export function Splash({ theme, port, historyFile }: SplashProps) {
  const brand = resolveColor(theme, 'brand');
  const rows: Array<[string, string]> = [
    ['mode', `${theme.label}  ·  t to switch`],
    ['telemetry', port ? `OTLP on 127.0.0.1:${port}` : 'starting…'],
    ['history', historyFile ? tildify(historyFile) : 'off — needs Node 22.5+'],
    ['runtime', `Node ${process.versions.node} · ${process.platform} ${process.arch}`],
  ];
  return (
    <Box flexDirection="column" justifyContent="center" width="100%" height="100%" paddingX={2}>
      <Text>
        <Text bold color={brand}>⬢ hivemon</Text>
        <Text dimColor>  v{VERSION}</Text>
      </Text>
      <Text dimColor>agents and machine, one view</Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.map(([k, v]) => (
          <Text key={k}>
            <Text dimColor>{k.padEnd(11)}</Text>
            {v}
          </Text>
        ))}
      </Box>
      <Text color={resolveColor(theme, 'ok')}>{'\n'}collecting the first samples…  <Text dimColor>any key to skip</Text></Text>
    </Box>
  );
}

export default Splash;
