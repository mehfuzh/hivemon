import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { Writable, PassThrough } from 'node:stream';
import { render } from 'ink';
import { AgentsTile } from '../src/components/AgentsTile.js';
import type { AgentSession } from '../src/lib/agents.js';
import { MONO_THEME } from '../src/lib/theme.js';

// Same capture trick as scripts/screenshot.tsx. Ink writes each frame to
// this stream in debug mode, with no cursor or erase sequences.
class Capture extends Writable {
  frames: string[] = [];
  columns = 80;
  rows = 24;
  isTTY = true;
  override _write(chunk: unknown, _enc: unknown, cb: () => void) {
    this.frames.push(String(chunk));
    cb();
  }
}

const session = (kind: AgentSession['kind'], id: string): AgentSession => ({
  id, kind, model: null, state: 'idle', tokens: 0, cost: 0, cwd: null,
  startedAt: 0, lastActivityAt: 0, lastEvent: null, commits: 0, prs: 0,
});

/** A session that reports its own state, as docent does. */
const reporting = (id: string, state: AgentSession['state'], detail: string | null): AgentSession =>
  ({ ...session('docent', id), state, detail, stateAt: 1 });

/** The tile's last frame for `sessions` in a `width`-wide tile, as plain text. */
async function tileText(sessions: AgentSession[], width = 68): Promise<string> {
  const stdout = new Capture();
  const stdin = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: () => void };
  stdin.isTTY = false;
  stdin.setRawMode = () => {};
  const app = render(
    React.createElement(AgentsTile, { width, height: 8, port: 4318, theme: MONO_THEME, sessions }),
    { stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false }
  );
  await new Promise((r) => setTimeout(r, 200));
  app.unmount();
  const frame = [...stdout.frames].reverse().find((f) => f.includes('STATE')) ?? '';
  return frame.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

test('docent\'s longest states fit the STATE column whole', async () => {
  const text = await tileText([
    reporting('cli-1', 'working', 'server:attachments'),
    reporting('cli-2', 'blocked', 'turn_failed'),
  ]);
  assert.ok(text.includes('working·attachments '), text);
  assert.ok(text.includes('blocked·turn_failed '), text);
});

test('the columns stay put as a reporting agent\'s state changes', async () => {
  const header = async (detail: string | null, state: AgentSession['state']) =>
    (await tileText([reporting('cli-1', state, detail)])).split('\n').find((l) => l.includes('STATE'));
  const ready = await header('ready', 'idle');
  assert.equal(await header('server:attachments', 'working'), ready);
  // quit, the row stays as wide until it's gone
  assert.equal(await header(null, 'done'), ready);
});

test('in a narrow tile STATE shrinks before TOKENS is cut', async () => {
  const docent = { ...reporting('cli-1', 'working', 'thinking'), tokens: 53_800 };
  const text = await tileText([docent], 54);
  assert.ok(text.includes('TOKENS'), text);
  assert.ok(text.includes('53.8k'), text);
  // the label is cut to fit, not lost
  assert.ok(text.includes('working'), text);
});

test('the AGENT column fits every kind, so SESSION lines up with the header', async () => {
  const stdout = new Capture();
  const stdin = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: () => void };
  stdin.isTTY = false;
  stdin.setRawMode = () => {};
  const app = render(
    React.createElement(AgentsTile, {
      width: 70, height: 8, port: 4318, theme: MONO_THEME,
      sessions: [session('claude', 'pid:101'), session('antigravity', 'pid:202')],
    }),
    { stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false }
  );
  await new Promise((r) => setTimeout(r, 200));
  app.unmount();

  const frame = [...stdout.frames].reverse().find((f) => f.includes('SESSION')) ?? '';
  const lines = frame.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n');
  // The column where the given text starts on its rendered line.
  const colOf = (needle: string): number => {
    const line = lines.find((l) => l.includes(needle));
    assert.ok(line, `no rendered line contains ${needle}`);
    return line!.indexOf(needle);
  };
  // Rows show the short session id, so compare where each id starts with
  // where SESSION sits in the header.
  const header = colOf('SESSION');
  assert.equal(colOf('p:101'), header);
  assert.equal(colOf('p:202'), header);
});
