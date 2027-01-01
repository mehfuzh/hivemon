import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTelemetryEnv, telemetryReachesHivemon } from '../src/lib/agent-env.js';

const FULL = {
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  OTEL_METRICS_EXPORTER: 'otlp',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
};

const FULL_PROTO = {
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  OTEL_METRICS_EXPORTER: 'otlp',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
};

test('the README export snippet reaches hivemon', () => {
  assert.equal(telemetryReachesHivemon(FULL, 4318, 'claude'), true);
});

test('http/protobuf reaches hivemon the same way http/json does', () => {
  assert.equal(telemetryReachesHivemon(FULL_PROTO, 4318, 'claude'), true);
  // a docent under the same protobuf export is gated on its own switch
  const { CLAUDE_CODE_ENABLE_TELEMETRY: _, ...otel } = FULL_PROTO;
  const docent = { ...otel, DOCENT_ENABLE_TELEMETRY: '1' };
  assert.equal(telemetryReachesHivemon(docent, 4318, 'docent'), true);
  assert.equal(telemetryReachesHivemon(docent, 4318, 'claude'), false);
  // and the parser sees it the same way
  const ps = 'target/debug/docent DOCENT_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp ' +
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318\n';
  assert.equal(telemetryReachesHivemon(parseTelemetryEnv(ps), 4318, 'docent'), true);
});

test('CLAUDE_CODE_ENABLE_TELEMETRY=1 alone does not count as exporting', () => {
  // the bug: such a claude was hidden from the Agents tile entirely
  assert.equal(telemetryReachesHivemon({ CLAUDE_CODE_ENABLE_TELEMETRY: '1' }, 4318, 'claude'), false);
});

test('telemetry off, other protocols or other endpoints do not reach hivemon', () => {
  assert.equal(telemetryReachesHivemon({ ...FULL, CLAUDE_CODE_ENABLE_TELEMETRY: '0' }, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_PROTOCOL: undefined }, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com' }, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon(FULL, 4400, 'claude'), false);
  assert.equal(
    telemetryReachesHivemon({ ...FULL, OTEL_METRICS_EXPORTER: 'console', OTEL_LOGS_EXPORTER: 'none' }, 4318, 'claude'),
    false
  );
});

test('an unset endpoint is OTLP default localhost:4318; per-signal settings win', () => {
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: undefined }, 4318, 'claude'), true);
  assert.equal(
    telemetryReachesHivemon(
      { ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://localhost:4318/v1/logs' },
      4318,
      'claude'
    ),
    true
  );
  assert.equal(
    telemetryReachesHivemon({ ...FULL, OTEL_LOGS_EXPORTER: 'none', OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'grpc' }, 4318, 'claude'),
    false
  );
});

test('parseTelemetryEnv reads ps -wwE output and /proc environ', () => {
  const ps = 'claude --continue TERM=xterm CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=otlp ' +
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/json OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 HOME=/x\n';
  assert.equal(telemetryReachesHivemon(parseTelemetryEnv(ps), 4318, 'claude'), true);
  const environ = ['HOME=/x', 'CLAUDE_CODE_ENABLE_TELEMETRY=1', 'SHELL=/bin/zsh', ''].join('\0');
  assert.deepEqual(parseTelemetryEnv(environ), { CLAUDE_CODE_ENABLE_TELEMETRY: '1' });
});

test('docent is gated on DOCENT_ENABLE_TELEMETRY, claude on its own switch', () => {
  // the bug: a docent exporting to hivemon kept its pid row next to its
  // telemetry row, because only CLAUDE_CODE_ENABLE_TELEMETRY was checked
  const { CLAUDE_CODE_ENABLE_TELEMETRY: _, ...otel } = FULL;
  const docent = { ...otel, DOCENT_ENABLE_TELEMETRY: '1' };
  assert.equal(telemetryReachesHivemon(docent, 4318, 'docent'), true);
  assert.equal(telemetryReachesHivemon(docent, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon(FULL, 4318, 'docent'), false);
  assert.equal(telemetryReachesHivemon({ DOCENT_ENABLE_TELEMETRY: '1' }, 4318, 'docent'), false);
  const ps = 'target/debug/docent DOCENT_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp ' +
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/json OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318\n';
  assert.equal(telemetryReachesHivemon(parseTelemetryEnv(ps), 4318, 'docent'), true);
});

test('opencode never counts as exporting, even under the full setup block', () => {
  // the bug: an opencode started from a shell with hivemon's setup block
  // passed the claude check, lost its pid row and vanished from the tile —
  // its own OTLP export (logs and traces, no switch) never yields a row
  const setup = { ...FULL, DOCENT_ENABLE_TELEMETRY: '1', ANTIGRAVITY_ENABLE_TELEMETRY: '1' };
  assert.equal(telemetryReachesHivemon(setup, 4318, 'opencode'), false);
  assert.equal(telemetryReachesHivemon(setup, 4318, 'claude'), true);
  assert.equal(telemetryReachesHivemon(setup, 4318, 'docent'), true);
  assert.equal(telemetryReachesHivemon(setup, 4318, 'antigravity'), true);
});

test('antigravity is gated on ANTIGRAVITY_ENABLE_TELEMETRY', () => {
  const { CLAUDE_CODE_ENABLE_TELEMETRY: _, ...otel } = FULL;
  const agy = { ...otel, ANTIGRAVITY_ENABLE_TELEMETRY: '1' };
  assert.equal(telemetryReachesHivemon(agy, 4318, 'antigravity'), true);
  assert.equal(telemetryReachesHivemon(agy, 4318, 'claude'), false);
  assert.equal(telemetryReachesHivemon(FULL, 4318, 'antigravity'), false);
  assert.equal(telemetryReachesHivemon({ ANTIGRAVITY_ENABLE_TELEMETRY: '1' }, 4318, 'antigravity'), false);
  const environ = [
    'ANTIGRAVITY_ENABLE_TELEMETRY=1',
    'OTEL_METRICS_EXPORTER=otlp',
    'OTEL_LOGS_EXPORTER=otlp',
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/json',
    'OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318',
    '',
  ].join('\0');
  assert.equal(telemetryReachesHivemon(parseTelemetryEnv(environ), 4318, 'antigravity'), true);
});
