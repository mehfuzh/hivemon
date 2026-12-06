#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { App } from './App.js';
import { parseThemeRequest } from './lib/theme.js';
import { detectBackground } from './lib/terminal.js';
import { flickerFreeStdout } from './lib/paint.js';
import { describeSetup, setupTelemetry, telemetryBlock } from './lib/setup.js';
import { VERSION } from './lib/version.js';

const args = process.argv.slice(2);

if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`hivemon v${VERSION} — an agentic process monitor

 Usage: hivemon [--theme=auto|color]   (or HIVEMON_THEME=… )
        hivemon setup   add the Claude Code telemetry exports to ~/.zshrc / ~/.bashrc
        (hmon is a short alias for hivemon)
        color (default) gives every tile its own btop-like colour, with
        claude in its brand orange.
        auto is monochrome: black/white/gray matched to your terminal's
        background, so its own tint (sepia, …) shows through.
 Keys:  q quit · space pause · t theme · a re-sync background · tab select · ←↑↓→ move
        u usage over time (24h / 7d / 30d) from a local SQLite history
 History: ~/.local/share/hivemon/usage.db (HIVEMON_DB to move it,
        HIVEMON_HISTORY=0 to turn it off). Needs Node 22.5+; off otherwise.
Needs a real terminal of at least 80×24.`);
  process.exit(0);
}

async function setup() {
  const port = Number(process.env.HIVEMON_OTLP_PORT ?? process.env.ATOP_OTLP_PORT ?? process.env.QTOP_OTLP_PORT) || undefined;
  try {
    console.log(describeSetup(await setupTelemetry({ port })));
  } catch (err) {
    console.error(`hivemon setup: couldn't update your shell rc (${(err as Error).message}).`);
    console.error('Add these lines to it by hand:' + telemetryBlock(port));
    process.exitCode = 1;
  }
}

if (args[0] === 'setup') {
  void setup();
} else {
  if (!process.stdin.isTTY) {
    console.error('hivemon needs a real terminal (stdin is not a TTY) of at least 80×24.');
    console.error('Run `hivemon` directly in your terminal, not through a pipe or a non-interactive shell.');
    process.exit(1);
  }
  void main();
}

async function main() {
  const mode = parseThemeRequest(args, process.env.HIVEMON_THEME ?? process.env.ATOP_THEME ?? process.env.QTOP_THEME);
  const bg = await detectBackground();
  render(<App mode={mode} background={bg} />, { stdout: flickerFreeStdout(process.stdout) });
}

