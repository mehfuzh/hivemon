import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startOtlpServer } from '../src/lib/otlp-server.js';
import type { EventRecord, MetricPoint } from '../src/lib/otlp.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

test('receiver accepts OTLP JSON metrics and logs on loopback', async () => {
  const metrics: MetricPoint[][] = [];
  const events: EventRecord[][] = [];
  const server = await startOtlpServer(
    { onMetrics: (p) => metrics.push(p), onEvents: (e) => events.push(e) },
    0 // free port
  );
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const post = (path: string, body: unknown, type = 'application/json') =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });

    const mres = await post('/v1/metrics', {
      resourceMetrics: [{
        scopeMetrics: [{
          metrics: [{ name: 'claude_code.session.count', sum: { dataPoints: [{ asInt: '1', attributes: [{ key: 'session.id', value: { stringValue: 's1' } }] }] } }],
        }],
      }],
    });
    assert.equal(mres.status, 200);
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0][0].name, 'claude_code.session.count');

    const lres = await post('/v1/logs', {
      resourceLogs: [{
        scopeLogs: [{
          logRecords: [{ attributes: [
            { key: 'event.name', value: { stringValue: 'claude_code.user_prompt' } },
            { key: 'session.id', value: { stringValue: 's1' } },
          ] }],
        }],
      }],
    });
    assert.equal(lres.status, 200);
    assert.equal(events[0][0].name, 'claude_code.user_prompt');

    assert.equal((await post('/v1/traces', {})).status, 404);
    assert.equal((await post('/v1/logs', {}, 'text/plain')).status, 415);
    const bad = await fetch(base + '/v1/logs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test('receiver accepts OTLP protobuf metrics and logs', async () => {
  const metrics: MetricPoint[][] = [];
  const events: EventRecord[][] = [];
  const server = await startOtlpServer(
    { onMetrics: (p) => metrics.push(p), onEvents: (e) => events.push(e) },
    0 // free port
  );
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const pbMetrics = readFileSync(join(fixturesDir, 'docent-metrics.pb'));
    const pbLogs = readFileSync(join(fixturesDir, 'docent-logs.pb'));

    const mres = await fetch(base + '/v1/metrics', {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf' },
      body: new Uint8Array(pbMetrics),
    });
    assert.equal(mres.status, 200);
    assert.equal(mres.headers.get('content-type'), 'application/x-protobuf');
    assert.equal(await mres.arrayBuffer().then((b) => b.byteLength), 0);
    assert.ok(metrics.length > 0);
    const usage = metrics.flat().filter((p) => p.name === 'docent.token.usage');
    assert.deepEqual(usage.map((p) => p.value).sort((a, b) => a - b), [3, 3455]);

    const lres = await fetch(base + '/v1/logs', {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf' },
      body: new Uint8Array(pbLogs),
    });
    assert.equal(lres.status, 200);
    assert.equal(lres.headers.get('content-type'), 'application/x-protobuf');
    assert.equal(await lres.arrayBuffer().then((b) => b.byteLength), 0);
    const states = events.flat().filter((e) => e.name === 'docent.agent_state');
    assert.equal(states.length, 5);
    for (const e of states) assert.equal(e.attrs['session.id'], 'cli-1797478149737686000-39480');
    assert.equal(states[0].attrs['state'], 'working');
    assert.equal(states[0].attrs['reason'], 'thinking');

    // malformed protobuf -> 400
    const bad = await fetch(base + '/v1/logs', {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf' },
      body: Buffer.from([0xff, 0xff, 0xff]),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});
