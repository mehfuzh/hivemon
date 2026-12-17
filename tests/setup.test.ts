import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  envScript, installSourceLine, rcFilesFor, refreshEnvScript, removeSourceLine, removeTelemetry,
  setupTelemetry, sourceLine,
} from '../src/lib/setup.js';
import { loadConfig, otlpPort } from '../src/lib/config.js';

const tmpHome = () => mkdtemp(path.join(os.tmpdir(), 'hivemon-setup-'));
const envFor = (home: string) => ({ XDG_CONFIG_HOME: path.join(home, '.config') });
const exists = (f: string) => access(f).then(() => true, () => false);

const LINE = sourceLine('/h/.config/hivemon/env.sh', '/h');

const LEGACY_090 = [
  '',
  '# hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver',
  'export CLAUDE_CODE_ENABLE_TELEMETRY=1',
  'export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp',
  'export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318',
  '',
].join('\n');

test('rcFilesFor: zsh uses ZDOTDIR, other shells are not set up', async () => {
  const home = await tmpHome();
  assert.deepEqual(await rcFilesFor('/bin/zsh', home, {}), [path.join(home, '.zshrc')]);
  assert.deepEqual(await rcFilesFor('/bin/zsh', home, { ZDOTDIR: '/z' }), ['/z/.zshrc']);
  assert.equal(await rcFilesFor('/usr/bin/fish', home, {}), null);
  assert.equal(await rcFilesFor(undefined, home, {}), null);
});

test('rcFilesFor: bash gets .bashrc plus the login file bash reads', async () => {
  const bashrc = (h: string) => path.join(h, '.bashrc');
  let home = await tmpHome();
  // nothing yet: macOS needs a .bash_profile, Linux terminals read .bashrc
  assert.deepEqual(await rcFilesFor('/bin/bash', home, {}, 'darwin'), [bashrc(home), path.join(home, '.bash_profile')]);
  assert.deepEqual(await rcFilesFor('/bin/bash', home, {}, 'linux'), [bashrc(home)]);
  // only .profile: use it, never create a .bash_profile that would hide it
  await writeFile(path.join(home, '.profile'), 'export EDITOR=vi\n');
  assert.deepEqual(await rcFilesFor('/bin/bash', home, {}, 'darwin'), [bashrc(home), path.join(home, '.profile')]);
  // .bash_profile wins over .profile, and is skipped when it loads .bashrc
  await writeFile(path.join(home, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
  assert.deepEqual(await rcFilesFor('/bin/bash', home, {}, 'darwin'), [bashrc(home)]);
  home = await tmpHome();
  await writeFile(path.join(home, '.bash_login'), 'export A=1\n');
  assert.deepEqual(await rcFilesFor('/bin/bash', home, {}, 'linux'), [bashrc(home), path.join(home, '.bash_login')]);
});

test('sourceLine writes paths under home as $HOME and guards with if', () => {
  assert.equal(LINE,
    '# hivemon telemetry (undo with: hivemon setup --remove)\n' +
    'if [ -r "$HOME/.config/hivemon/env.sh" ]; then . "$HOME/.config/hivemon/env.sh"; fi');
  assert.ok(sourceLine('/opt/x/hivemon/env.sh', '/h').includes('"/opt/x/hivemon/env.sh"'));
  assert.equal(sourceLine('/h/.config/hivemon/env.sh', '/h//'), LINE, 'unnormalised home');
});

test('envScript sets defaults that an existing value overrides', () => {
  const script = envScript({ otlpPort: 5555 });
  const run = (pre: string) => execFileSync('sh', ['-c', `${pre}\n${script}\necho "$OTEL_EXPORTER_OTLP_ENDPOINT $OTEL_METRIC_EXPORT_INTERVAL"`], { env: {} }).toString().trim();
  assert.equal(run(''), 'http://127.0.0.1:5555 10000');
  assert.equal(run('OTEL_METRIC_EXPORT_INTERVAL=5000'), 'http://127.0.0.1:5555 5000');
  assert.ok(envScript().includes('DOCENT_ENABLE_TELEMETRY:=1'));
  assert.ok(envScript().includes('ANTIGRAVITY_ENABLE_TELEMETRY:=1'));
});

test('installSourceLine appends once, separated from existing content', () => {
  const r = installSourceLine('alias ll="ls -l"', LINE);
  assert.deepEqual(r, { content: `alias ll="ls -l"\n\n${LINE}\n`, present: false, removed: 0, oldPorts: [], kept: [] });
  const again = installSourceLine(r.content, LINE);
  assert.equal(again.content, r.content);
  assert.equal(again.present, true);
  assert.equal(installSourceLine('', LINE).content, LINE + '\n');
});

test('installSourceLine replaces the 0.9.0 block in place', () => {
  const r = installSourceLine('alias ll="ls -l"\n' + LEGACY_090 + 'alias g=git\n', LINE);
  assert.equal(r.content, `alias ll="ls -l"\n\n${LINE}\nalias g=git\n`);
  assert.equal(r.removed, 4);
  assert.deepEqual(r.oldPorts, [4318]);
  assert.deepEqual(r.kept, []);
});

test('installSourceLine migrates a partial legacy block (header + one export)', () => {
  const before = 'x=1\n# hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver\nexport CLAUDE_CODE_ENABLE_TELEMETRY=1\n';
  assert.equal(installSourceLine(before, LINE).content, `x=1\n${LINE}\n`);
});

test('installSourceLine scrubs the README snippet pasted without a header', () => {
  const pasted = [
    'alias ll="ls -l"',
    'export CLAUDE_CODE_ENABLE_TELEMETRY=1',
    'export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp',
    'export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:5555"',
    'export OTEL_METRIC_EXPORT_INTERVAL=10000   # faster metric updates',
    'export OTEL_LOGS_EXPORT_INTERVAL=1000      # faster event updates',
    'alias g=git',
    '',
  ].join('\n');
  const r = installSourceLine(pasted, LINE);
  assert.equal(r.content,
    `alias ll="ls -l"\n${LINE}\nexport OTEL_LOGS_EXPORT_INTERVAL=1000      # faster event updates\nalias g=git\n`);
  assert.deepEqual(r.oldPorts, [5555]);
  assert.deepEqual(r.kept, [], 'OTEL_LOGS_EXPORT_INTERVAL is not an env.sh variable');
});

test('installSourceLine keeps exports with the user\'s own values, and reports them', () => {
  const mine = [
    'export OTEL_EXPORTER_OTLP_ENDPOINT=https://collector.example:4318',
    'export CLAUDE_CODE_ENABLE_TELEMETRY=1 MY_VAR=x',
    'if true; then',
    '  export CLAUDE_CODE_ENABLE_TELEMETRY=1',
    'fi',
    '',
  ].join('\n');
  const r = installSourceLine(mine, LINE);
  assert.equal(r.removed, 0);
  assert.equal(r.content, `${mine}\n${LINE}\n`);
  assert.deepEqual(r.kept, [
    '1: export OTEL_EXPORTER_OTLP_ENDPOINT=https://collector.example:4318',
    '2: export CLAUDE_CODE_ENABLE_TELEMETRY=1 MY_VAR=x',
    '4: export CLAUDE_CODE_ENABLE_TELEMETRY=1',
  ]);
});

test('installSourceLine scrubs stragglers even when the source line is present', () => {
  const r = installSourceLine(`${LINE}\nexport DOCENT_ENABLE_TELEMETRY=1\n`, LINE);
  assert.equal(r.content, `${LINE}\n`);
  assert.equal(r.present, true);
  assert.equal(r.removed, 1);
});

test('removeSourceLine drops the line and legacy blocks, keeping the rest', () => {
  const installed = installSourceLine('alias ll="ls -l"\n', LINE).content;
  assert.deepEqual(removeSourceLine(installed), { content: 'alias ll="ls -l"\n', changed: true });
  assert.deepEqual(removeSourceLine('alias ll="ls -l"\n' + LEGACY_090), { content: 'alias ll="ls -l"\n', changed: true });
  assert.equal(removeSourceLine('# hivemon/env.sh is cool\n').changed, false);
  const cmd = LINE.split('\n')[1];
  assert.deepEqual(removeSourceLine(`# my note\n${cmd}\n`), { content: '# my note\n', changed: true },
    'only our own comment is removed with the line');
  assert.deepEqual(removeSourceLine('export DOCENT_ENABLE_TELEMETRY=1\nexport OTEL_METRIC_EXPORT_INTERVAL=5000\n'),
    { content: 'export OTEL_METRIC_EXPORT_INTERVAL=5000\n', changed: true });
});

test('setup writes env.sh and the rc line, and is idempotent', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const rc = path.join(home, '.zshrc');
  await writeFile(rc, 'alias ll="ls -l"\n');
  const r = await setupTelemetry({ shell: '/bin/zsh', home, env });
  assert.equal(r.kind, 'done');
  assert.ok(r.kind === 'done' && r.files[0].change === 'added' && r.savedPort === undefined);
  assert.equal(r.hooks.change, 'added');
  assert.ok(await exists(path.join(home, '.gemini/config/hooks.json')));
  assert.equal(await readFile(path.join(home, '.config/hivemon/env.sh'), 'utf8'), envScript());
  assert.equal(await exists(path.join(home, '.config/hivemon/config.json')), false, 'defaults are not saved');
  const r2 = await setupTelemetry({ shell: '/bin/zsh', home, env });
  assert.ok(r2.kind === 'done' && r2.files[0].change === 'present');
  assert.equal(r2.hooks.change, 'present');
  const content = await readFile(rc, 'utf8');
  assert.equal(content.split('hivemon/env.sh').length - 1, 2, 'one line, path quoted twice');
});

test('setup saves an explicit port to config.json, and the receiver reads it', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const r = await setupTelemetry({ shell: '/bin/bash', home, env, port: 5555 });
  assert.ok(r.kind === 'done' && r.savedPort === 5555);
  assert.deepEqual(loadConfig(env), { otlpPort: 5555 });
  assert.equal(otlpPort(env), 5555);
  assert.equal(otlpPort({ ...env, HIVEMON_OTLP_PORT: '6000' }), 6000, 'env var beats config');
  assert.ok((await readFile(path.join(home, '.config/hivemon/env.sh'), 'utf8')).includes('127.0.0.1:5555'));
});

test('setup carries a custom port from a removed rc export into config.json', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const rc = path.join(home, '.zshrc');
  await writeFile(rc, 'export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:5555\n');
  const r = await setupTelemetry({ shell: '/bin/zsh', home, env });
  assert.ok(r.kind === 'done' && r.files[0].change === 'migrated' && r.files[0].removed === 1 && r.savedPort === 5555);
  assert.deepEqual(loadConfig(env), { otlpPort: 5555 });
  assert.ok((await readFile(path.join(home, '.config/hivemon/env.sh'), 'utf8')).includes('127.0.0.1:5555'));
});

test('setup keeps an existing http/json environment on the working protocol', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const rc = path.join(home, '.zshrc');
  await writeFile(rc, 'export OTEL_EXPORTER_OTLP_PROTOCOL=http/json\n');
  const r = await setupTelemetry({ shell: '/bin/zsh', home, env });
  assert.ok(r.kind === 'done');
  assert.ok(r.kind === 'done' && r.files[0].change === 'migrated' && r.files[0].removed === 1);
  assert.deepEqual(r.kind === 'done' ? r.files[0].kept : [], [],
    'http/json is treated as the old default, not as the user\'s own value');
  const envFile = await readFile(path.join(home, '.config/hivemon/env.sh'), 'utf8');
  assert.ok(envFile.includes('OTEL_EXPORTER_OTLP_PROTOCOL:=http/protobuf'),
    'a fresh install still defaults to http/protobuf');
});

test('setup handles unknown shells by writing env.sh and printing the line', async () => {
  const home = await tmpHome();
  const r = await setupTelemetry({ shell: '/usr/bin/fish', home, env: envFor(home) });
  assert.equal(r.kind, 'unknown-shell');
  assert.ok(r.kind === 'unknown-shell' && r.exports.includes('export CLAUDE_CODE_ENABLE_TELEMETRY=1'));
  assert.ok(await exists(path.join(home, '.config/hivemon/env.sh')));
});

test('refreshEnvScript rewrites a stale env.sh but never creates one', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const file = path.join(home, '.config/hivemon/env.sh');
  assert.equal(await refreshEnvScript(env), false);
  assert.equal(await exists(file), false);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, ': "${CLAUDE_CODE_ENABLE_TELEMETRY:=1}"; export CLAUDE_CODE_ENABLE_TELEMETRY\n');
  assert.equal(await refreshEnvScript(env), true);
  assert.equal(await readFile(file, 'utf8'), envScript());
  assert.equal(await refreshEnvScript(env), false);
});

test('remove undoes setup', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const rc = path.join(home, '.zshrc');
  await writeFile(rc, 'alias ll="ls -l"\n');
  await setupTelemetry({ shell: '/bin/zsh', home, env });
  assert.deepEqual(await removeTelemetry({ home, env }), { changed: [rc], envRemoved: true, hooksRemoved: true });
  assert.equal(await readFile(rc, 'utf8'), 'alias ll="ls -l"\n');
  assert.equal(await exists(path.join(home, '.config/hivemon/env.sh')), false);
  assert.equal(await exists(path.join(home, '.gemini/config/hooks.json')), false);
  assert.deepEqual(await removeTelemetry({ home, env }), { changed: [], envRemoved: false, hooksRemoved: false });
});

test('setup on macOS bash writes .bashrc and .bash_profile, and remove cleans both', async () => {
  const home = await tmpHome();
  const env = envFor(home);
  const r = await setupTelemetry({ shell: '/bin/bash', home, env, platform: 'darwin' });
  assert.ok(r.kind === 'done');
  assert.deepEqual(r.files.map((f) => [path.basename(f.rc), f.change]), [['.bashrc', 'added'], ['.bash_profile', 'added']]);
  for (const f of ['.bashrc', '.bash_profile']) {
    assert.ok((await readFile(path.join(home, f), 'utf8')).includes('hivemon/env.sh'), f);
  }
  const out = execFileSync('bash', ['-lc', 'echo $CLAUDE_CODE_ENABLE_TELEMETRY'], { env: { HOME: home, PATH: '/usr/bin:/bin' } });
  assert.equal(out.toString().trim(), '1', 'a bash login shell picks it up');
  const rm = await removeTelemetry({ home, env });
  assert.deepEqual(rm.changed.map((f) => path.basename(f)).sort(), ['.bash_profile', '.bashrc']);
});

test('setup writes $ZDOTDIR/.zshrc, creating the folder if needed', async () => {
  const home = await tmpHome();
  const zdot = path.join(home, '.config/zsh');
  const r = await setupTelemetry({ shell: '/bin/zsh', home, env: { ...envFor(home), ZDOTDIR: zdot } });
  assert.ok(r.kind === 'done' && r.files[0].rc === path.join(zdot, '.zshrc'));
  assert.ok(await exists(path.join(zdot, '.zshrc')));
  assert.equal(await exists(path.join(home, '.zshrc')), false);
});
