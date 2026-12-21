#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { App } from './App.js';
import { parseThemeRequest } from './lib/theme.js';
import { detectBackground } from './lib/terminal.js';
import { flickerFreeStdout } from './lib/paint.js';
import {
  describeRemove, describeSetup, manualSetup, refreshEnvScript, removeTelemetry, setupTelemetry,
} from './lib/setup.js';
import { envOtlpPort, validPort } from './lib/config.js';
import { VERSION } from './lib/version.js';
import { soundSetting } from './lib/alert.js';
import { antigravityHookOutput, emitAntigravityHook } from './lib/antigravity.js';

const args = process.argv.slice(2);

if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`hivemon v${VERSION} — an agentic process monitor

 Usage: hivemon [--theme=auto|color] [--no-sound]   (or HIVEMON_THEME=… )
        hivemon setup [--port N]   write ~/.config/hivemon/env.sh (Claude Code,
                    docent, and Antigravity telemetry), load it from ~/.zshrc /
                    ~/.bashrc, and install the Antigravity hooks.json emitter
        hivemon setup --remove     undo that
        hivemon hook antigravity   internal hook bridge for Antigravity CLI (agy)
        (hmon is a short alias for hivemon)
        color (default) gives every tile its own btop-like colour, with
        claude in its brand orange.
        auto is monochrome: black/white/gray matched to your terminal's
        background, so its own tint (sepia, …) shows through.
 Keys:  q quit · space pause · t theme · a re-sync background · tab select · ←↑↓→ move
        u usage over time (24h / 7d / 30d) from a local SQLite history
 Sound: the terminal bell rings when an agent becomes blocked (waiting on
        you); --no-sound or HIVEMON_SOUND=0 turns it off. On macOS,
        HIVEMON_SOUND=Glass (or Ping, Submarine, … or a file path) plays that
        sound instead.
 History: ~/.local/share/hivemon/usage.db (HIVEMON_DB to move it,
        HIVEMON_HISTORY=0 to turn it off). Needs Node 22.5+; off otherwise.
Needs a real terminal of at least 80×24.`);
  process.exit(0);
}

/** `--port N` / `--port=N` from setup's arguments; null when malformed. */
function portArg(rest: string[]): number | undefined | null {
  const i = rest.findIndex((a) => a === '--port' || a.startsWith('--port='));
  if (i === -1) return undefined;
  const n = Number(rest[i].includes('=') ? rest[i].split('=')[1] : rest[i + 1]);
  return validPort(n) ? n : null;
}

async function setup(rest: string[]) {
  const remove = rest.includes('--remove');
  try {
    if (remove) {
      console.log(describeRemove(await removeTelemetry()));
      return;
    }
    const flag = portArg(rest);
    if (flag === null) {
      console.error('hivemon setup: --port needs a port number (1–65535).');
      process.exitCode = 2;
      return;
    }
    console.log(describeSetup(await setupTelemetry({ port: flag ?? envOtlpPort() })));
  } catch (err) {
    console.error(`hivemon setup: ${(err as Error).message}`);
    if (!remove) console.error(manualSetup());
    process.exitCode = 1;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function runAntigravityHook(eventName?: string) {
  let out = antigravityHookOutput(eventName);
  try {
    const raw = await readStdin();
    out = await emitAntigravityHook(raw, { eventName });
  } catch {
    // never block or fail agy hooks
  }
  process.stdout.write(JSON.stringify(out) + '\n');
}

if (args[0] === 'setup') {
  void setup(args.slice(1));
} else if (args[0] === 'hook' && args[1] === 'antigravity') {
  void runAntigravityHook(args[2]);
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
  void refreshEnvScript();
  const bg = await detectBackground();
  render(<App mode={mode} background={bg} sound={soundSetting(args)} />, { stdout: flickerFreeStdout(process.stdout) });
}

