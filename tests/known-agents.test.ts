import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_KINDS, ENABLE_VARS, KNOWN_AGENTS, PRICED_KINDS, TELEMETRY_PREFIXES,
  enableVar, isHelperProcess, kindForService,
} from '../src/lib/known-agents.js';
import { KIND_SLOT, procKind, telemetryHint } from '../src/lib/agents.js';
import { parseTelemetryEnv, telemetryReachesHivemon } from '../src/lib/agent-env.js';
import { COLOR_SLOTS } from '../src/lib/theme.js';

test('the table lists the agents hivemon supports today', () => {
  assert.deepEqual(AGENT_KINDS, ['claude', 'docent', 'opencode']);
  assert.deepEqual(PRICED_KINDS, ['claude']);
  assert.deepEqual(ENABLE_VARS, ['CLAUDE_CODE_ENABLE_TELEMETRY', 'DOCENT_ENABLE_TELEMETRY']);
  assert.deepEqual(TELEMETRY_PREFIXES, ['claude_code.', 'docent.']);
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
