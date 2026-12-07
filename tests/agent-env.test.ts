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

test('the README export snippet reaches hivemon', () => {
  assert.equal(telemetryReachesHivemon(FULL, 4318), true);
});

test('CLAUDE_CODE_ENABLE_TELEMETRY=1 alone does not count as exporting', () => {
  // the bug: such a claude was hidden from the Agents tile entirely
  assert.equal(telemetryReachesHivemon({ CLAUDE_CODE_ENABLE_TELEMETRY: '1' }, 4318), false);
});

test('telemetry off, other protocols or other endpoints do not reach hivemon', () => {
  assert.equal(telemetryReachesHivemon({ ...FULL, CLAUDE_CODE_ENABLE_TELEMETRY: '0' }, 4318), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, 4318), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_PROTOCOL: undefined }, 4318), false);
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com' }, 4318), false);
  assert.equal(telemetryReachesHivemon(FULL, 4400), false);
  assert.equal(
    telemetryReachesHivemon({ ...FULL, OTEL_METRICS_EXPORTER: 'console', OTEL_LOGS_EXPORTER: 'none' }, 4318),
    false
  );
});

test('an unset endpoint is OTLP default localhost:4318; per-signal settings win', () => {
  assert.equal(telemetryReachesHivemon({ ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: undefined }, 4318), true);
  assert.equal(
    telemetryReachesHivemon(
      { ...FULL, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://localhost:4318/v1/logs' },
      4318
    ),
    true
  );
  assert.equal(
    telemetryReachesHivemon({ ...FULL, OTEL_LOGS_EXPORTER: 'none', OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'grpc' }, 4318),
    false
  );
});

test('parseTelemetryEnv reads ps -wwE output and /proc environ', () => {
  const ps = 'claude --continue TERM=xterm CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_METRICS_EXPORTER=otlp ' +
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/json OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 HOME=/x\n';
  assert.equal(telemetryReachesHivemon(parseTelemetryEnv(ps), 4318), true);
  const environ = ['HOME=/x', 'CLAUDE_CODE_ENABLE_TELEMETRY=1', 'SHELL=/bin/zsh', ''].join('\0');
  assert.deepEqual(parseTelemetryEnv(environ), { CLAUDE_CODE_ENABLE_TELEMETRY: '1' });
});
