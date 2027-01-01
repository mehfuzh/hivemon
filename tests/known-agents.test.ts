import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_KINDS, ENABLE_VARS, KNOWN_AGENTS, PRICED_KINDS, TELEMETRY_PREFIXES,
  agentHome, enableVar, isHelperProcess, kindForService,
} from '../src/lib/known-agents.js';
import { KIND_SLOT, procKind, telemetryHint } from '../src/lib/agents.js';
import { parseTelemetryEnv, telemetryReachesHivemon } from '../src/lib/agent-env.js';
import { COLOR_SLOTS } from '../src/lib/theme.js';
import { projectsDir } from '../src/lib/collectors/claude.js';

test('the table lists the agents hivemon supports today', () => {
  assert.deepEqual(AGENT_KINDS, ['claude', 'docent', 'opencode', 'copilot', 'codex', 'gemini', 'cursor', 'antigravity']);
  assert.deepEqual(PRICED_KINDS, ['claude']);
  assert.deepEqual(ENABLE_VARS, ['CLAUDE_CODE_ENABLE_TELEMETRY', 'DOCENT_ENABLE_TELEMETRY', 'ANTIGRAVITY_ENABLE_TELEMETRY']);
  assert.deepEqual(TELEMETRY_PREFIXES, ['claude_code.', 'docent.', 'antigravity.']);
  assert.equal(enableVar('opencode'), null);
});

test('every agent has a theme colour slot', () => {
  for (const kind of AGENT_KINDS) {
    assert.ok(COLOR_SLOTS.includes(KNOWN_AGENTS[kind].slot), kind);
    assert.equal(KIND_SLOT[kind], KNOWN_AGENTS[kind].slot);
  }
});

test('kindForService maps service.name, defaulting to claude', () => {
  assert.equal(kindForService('claude-code'), 'claude');
  assert.equal(kindForService('docent'), 'docent');
  assert.equal(kindForService('opencode'), 'opencode');
  assert.equal(kindForService('antigravity'), 'antigravity');
  assert.equal(kindForService('antigravity-cli'), 'antigravity');
  assert.equal(kindForService(''), 'claude');
  assert.equal(kindForService('something-else'), 'claude');
});

test('helper processes come from the table', () => {
  assert.ok(isHelperProcess('/usr/local/bin/claude --chrome-native-host'));
  assert.ok(isHelperProcess('docent __agent-serve'));
  assert.ok(isHelperProcess('python3 -m smartloop.worker'));
  assert.ok(!isHelperProcess('claude --resume'));
  assert.equal(procKind({ pid: 1, name: 'claude', command: 'claude --chrome-native-host' }), null);
  assert.equal(procKind({ pid: 1, name: 'node', command: '/opt/bin/opencode', params: '' }), 'opencode');
});

test('codex app-server daemon processes are helpers, not sessions', () => {
  const daemon = '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --analytics-default-enabled --managed-daemon';
  const loop = '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server daemon pid-update-loop';
  assert.ok(isHelperProcess(daemon.toLowerCase()));
  assert.ok(isHelperProcess(loop.toLowerCase()));
  assert.equal(procKind({ pid: 1, name: 'codex', command: daemon }), null);
  assert.equal(procKind({ pid: 1, name: 'codex', command: loop }), null);
  assert.equal(procKind({ pid: 1, name: 'codex', command: 'codex' }), 'codex');
});

test('each agent is gated on its own switch from the table', () => {
  const env = parseTelemetryEnv(
    'docent DOCENT_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=otlp OTEL_EXPORTER_OTLP_PROTOCOL=http/json'
  );
  assert.equal(env.DOCENT_ENABLE_TELEMETRY, '1');
  assert.ok(telemetryReachesHivemon(env, 4318, 'docent'));
  assert.ok(!telemetryReachesHivemon(env, 4318, 'claude'));
  assert.ok(!telemetryReachesHivemon(env, 4318, 'opencode'));
});

test('telemetryHint lists every switch from the table', () => {
  const hint = telemetryHint(4318, false).join('\n');
  for (const v of ENABLE_VARS) assert.ok(hint.includes(`export ${v}=1`), v);
});

test('process-only agents are matched but never gated on telemetry', () => {
  const kind = (name: string, command: string, params = '') => procKind({ pid: 1, name, command, params });
  assert.equal(kind('copilot', 'copilot'), 'copilot');
  assert.equal(kind('codex', '/opt/homebrew/bin/codex', '--full-auto'), 'codex');
  assert.equal(kind('node', 'node', '/opt/homebrew/bin/gemini'), 'gemini');
  // cursor-agent re-execs node with its own path as argv[0]
  assert.equal(
    kind('node', '/Users/x/.local/bin/cursor-agent', '--use-system-ca /Users/x/.local/share/cursor-agent/versions/1/index.js'),
    'cursor',
  );
  // the Cursor editor and VS Code's Copilot language server are not agents
  assert.equal(kind('Cursor', '/Applications/Cursor.app/Contents/MacOS/Cursor'), null);
  assert.equal(kind('node', '/x/extensions/github.copilot-1.2/dist/copilot-language-server', '--stdio'), null);
  assert.equal(kind('agy', 'agy'), 'antigravity');
  // newer cursor-agent installs are the Grok agent host, also started as `grok`
  assert.equal(kind('grok', '/Users/x/.local/bin/grok'), 'cursor');
  // its helpers, a socket sweep script and a node runtime, are not sessions
  assert.equal(kind('sh', '/bin/sh -c socket=$1 remove_after_exit=$2', '/Users/x/.grok/agent-host/daemon-1.sock'), null);
  assert.equal(kind('node', '/Users/x/.grok/runtime/abc/node/bin/node'), null);
  for (const k of ['copilot', 'codex', 'gemini', 'cursor'] as const) {
    assert.equal(enableVar(k), null, k);
    assert.equal(KNOWN_AGENTS[k].slot, 'agents', k);
  }
  assert.equal(enableVar('antigravity'), 'ANTIGRAVITY_ENABLE_TELEMETRY');
  assert.equal(KNOWN_AGENTS.antigravity.slot, 'antigravity');
});

test('every agent has a local key, and only docent has no local data', () => {
  for (const kind of AGENT_KINDS) {
    assert.ok('local' in KNOWN_AGENTS[kind], kind);
    assert.equal(KNOWN_AGENTS[kind].local === null, kind === 'docent', kind);
  }
});

test('agentHome: defaults under home, and env overrides', () => {
  assert.equal(agentHome('claude', {}, '/h'), '/h/.claude');
  assert.equal(agentHome('claude', { CLAUDE_CONFIG_DIR: '/c' }, '/h'), '/c');
  assert.equal(agentHome('copilot', {}, '/h'), '/h/.copilot');
  assert.equal(agentHome('copilot', { COPILOT_HOME: '/c' }, '/h'), '/c');
  assert.equal(agentHome('codex', {}, '/h'), '/h/.codex');
  assert.equal(agentHome('codex', { CODEX_HOME: '/c' }, '/h'), '/c');
});

test('agentHome: opencode appends sub to XDG_DATA_HOME', () => {
  assert.equal(agentHome('opencode', {}, '/h'), '/h/.local/share/opencode');
  assert.equal(agentHome('opencode', { XDG_DATA_HOME: '/x' }, '/h'), '/x/opencode');
});

test('agentHome: antigravity lives under .gemini', () => {
  assert.equal(agentHome('antigravity', {}, '/h'), '/h/.gemini/antigravity-cli');
});

test('agentHome: an empty or whitespace env value falls back to the default', () => {
  assert.equal(agentHome('claude', { CLAUDE_CONFIG_DIR: '' }, '/h'), '/h/.claude');
  assert.equal(agentHome('claude', { CLAUDE_CONFIG_DIR: '   ' }, '/h'), '/h/.claude');
  assert.equal(agentHome('opencode', { XDG_DATA_HOME: '  ' }, '/h'), '/h/.local/share/opencode');
});

test('agentHome: docent has no local data', () => {
  assert.equal(agentHome('docent', {}, '/h'), null);
});

test('projectsDir uses agentHome', () => {
  assert.equal(projectsDir({ CLAUDE_CONFIG_DIR: '/c' }), '/c/projects');
});
