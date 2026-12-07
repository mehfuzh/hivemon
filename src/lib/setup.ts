import { appendFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_OTLP_PORT } from './otlp-server.js';

/**
 * `hivemon setup`: add the Claude Code OTLP exports to the user's shell rc so
 * `claude` reports to hivemon's loopback receiver.
 *
 * This lives in the app, not the Homebrew formula: Homebrew runs a formula's
 * post-install with HOME pointed at a throwaway temp folder, inside a sandbox
 * that denies the real home, so a formula cannot edit ~/.zshrc.
 */

export function telemetryBlock(port = DEFAULT_OTLP_PORT): string {
  return [
    '',
    '# hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver',
    'export CLAUDE_CODE_ENABLE_TELEMETRY=1',
    'export DOCENT_ENABLE_TELEMETRY=1',
    'export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp',
    'export OTEL_EXPORTER_OTLP_PROTOCOL=http/json',
    `export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:${port}`,
    'export OTEL_METRIC_EXPORT_INTERVAL=10000',
    '',
  ].join('\n');
}

/** The rc file for a login shell path ($SHELL), or null for other shells. */
export function rcFileFor(shell: string | undefined, home: string): string | null {
  const name = path.basename(shell ?? '');
  if (name === 'zsh') return path.join(home, '.zshrc');
  if (name === 'bash') return path.join(home, '.bashrc');
  return null;
}

export function hasTelemetryExports(rcContent: string): boolean {
  return rcContent.includes('CLAUDE_CODE_ENABLE_TELEMETRY');
}

export type SetupResult =
  | { kind: 'added'; rc: string }
  | { kind: 'already'; rc: string }
  | { kind: 'unknown-shell'; block: string };

export async function setupTelemetry(opts: {
  shell?: string;
  home?: string;
  port?: number;
} = {}): Promise<SetupResult> {
  const home = opts.home ?? os.homedir();
  const block = telemetryBlock(opts.port);
  const rc = rcFileFor(opts.shell ?? process.env.SHELL, home);
  if (!rc) return { kind: 'unknown-shell', block };
  let content = '';
  try {
    content = await readFile(rc, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (hasTelemetryExports(content)) return { kind: 'already', rc };
  await appendFile(rc, block);
  return { kind: 'added', rc };
}

export function describeSetup(result: SetupResult): string {
  switch (result.kind) {
    case 'added':
      return `✔ Added the Claude Code telemetry exports to ${result.rc}.\n` +
        '  Open a new shell (or `source` it), then run claude — its sessions light up the Agents tile.';
    case 'already':
      return `Telemetry is already configured in ${result.rc}; nothing changed.`;
    case 'unknown-shell':
      return "Couldn't tell your shell from $SHELL (only zsh and bash are set up automatically).\n" +
        'Add this to the rc file of the shell you run claude from:\n' + result.block;
  }
}
