import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { rcFileFor, setupTelemetry, telemetryBlock } from '../src/lib/setup.js';

const tmpHome = () => mkdtemp(path.join(os.tmpdir(), 'hivemon-setup-'));

test('rcFileFor picks .zshrc / .bashrc from $SHELL, null otherwise', () => {
  assert.equal(rcFileFor('/bin/zsh', '/h'), path.join('/h', '.zshrc'));
  assert.equal(rcFileFor('/opt/homebrew/bin/bash', '/h'), path.join('/h', '.bashrc'));
  assert.equal(rcFileFor('/usr/bin/fish', '/h'), null);
  assert.equal(rcFileFor(undefined, '/h'), null);
});

test('setup appends the exports to an existing rc, keeping its content', async () => {
  const home = await tmpHome();
  const rc = path.join(home, '.zshrc');
  await writeFile(rc, 'alias ll="ls -l"\n');
  const r = await setupTelemetry({ shell: '/bin/zsh', home });
  assert.deepEqual(r, { kind: 'added', rc });
  const content = await readFile(rc, 'utf8');
  assert.ok(content.startsWith('alias ll="ls -l"\n'));
  assert.ok(content.includes('export CLAUDE_CODE_ENABLE_TELEMETRY=1'));
  assert.ok(content.includes('OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318'));
});

test('setup creates the rc when missing and is idempotent', async () => {
  const home = await tmpHome();
  const rc = path.join(home, '.bashrc');
  assert.equal((await setupTelemetry({ shell: '/bin/bash', home })).kind, 'added');
  assert.deepEqual(await setupTelemetry({ shell: '/bin/bash', home }), { kind: 'already', rc });
  const content = await readFile(rc, 'utf8');
  assert.equal(content.split('CLAUDE_CODE_ENABLE_TELEMETRY').length - 1, 1);
});

test('setup returns the block for unknown shells and honours a custom port', async () => {
  const home = await tmpHome();
  const r = await setupTelemetry({ shell: '/usr/bin/fish', home, port: 5555 });
  assert.equal(r.kind, 'unknown-shell');
  assert.ok(r.kind === 'unknown-shell' && r.block.includes('127.0.0.1:5555'));
  assert.ok(telemetryBlock().includes('127.0.0.1:4318'));
});
