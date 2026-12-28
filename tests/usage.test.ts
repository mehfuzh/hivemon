import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../src/lib/collectors/claude.js';
import type { AgentSession } from '../src/lib/agents.js';
import { barChart } from '../src/lib/graph.js';
import {
  HOUR_MS, UsageRecorder, dayStart, openUsageDb, queryUsage, rangeBuckets, usageDbPath,
} from '../src/lib/usage-db.js';
import { axisLine, fmtDuration } from '../src/components/UsageView.js';

const NOW = Date.parse('2026-12-04T12:00:30Z');
const line = (o: unknown) => JSON.stringify(o);

const session = (over: Partial<AgentSession>): AgentSession => ({
  id: 's1', kind: 'claude', model: 'claude-opus-4-5', state: 'working', tokens: 0, cost: 0,
  cwd: null, startedAt: NOW, lastActivityAt: NOW, lastEvent: null, commits: 0, prs: 0, ...over,
});

const db = () => {
  const d = openUsageDb(':memory:');
  assert.ok(d, 'node:sqlite should be available on the test Node');
  return d;
};

test('parseTranscript counts a message once though Claude Code repeats it per content block', () => {
  const msg = (blockTs: string) => line({
    type: 'assistant', timestamp: blockTs, requestId: 'req_1',
    message: { id: 'msg_1', model: 'claude-opus-4-5', stop_reason: null, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1000 } },
  });
  const text = [msg('2026-12-04T11:58:01Z'), msg('2026-12-04T11:58:02Z'), msg('2026-12-04T11:58:03Z'),
    line({ type: 'assistant', timestamp: '2026-12-04T11:59:10Z', requestId: 'req_2',
      message: { id: 'msg_2', model: 'claude-opus-4-5', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 5 } } }),
  ].join('\n');
  const snap = parseTranscript(text, NOW)!;
  assert.equal(snap.tokens, 1130); // 1120 once + 10, not 3×1120 + 10
  assert.deepEqual(snap.buckets.map((b) => [new Date(b.bucket).toISOString(), b.tokens]), [
    ['2026-12-04T11:58:00.000Z', 1120],
    ['2026-12-04T11:59:00.000Z', 10],
  ]);
});

test('recorder: transcript buckets are idempotent across flushes and restarts', () => {
  const d = db();
  const s = session({ id: 'pid:9', usage: { key: 'claude:abc', buckets: [
    { bucket: NOW - 60_000 * 2, model: 'claude-opus-4-5', tokens: 500, cost: 0 },
    { bucket: NOW - 60_000, model: 'claude-opus-4-5', tokens: 300, cost: 0 },
  ] } });
  const r = new UsageRecorder(d, NOW - 15_000);
  r.observeSessions([s]);
  r.flush(NOW);
  r.flush(NOW + 15_000);
  // a fresh recorder (hivemon restarted) re-reads the same transcript
  const r2 = new UsageRecorder(d, NOW);
  r2.observeSessions([s]);
  r2.flush(NOW + 30_000);
  assert.equal(queryUsage(d, '24h', NOW).totals.all, 800);
});

test('recorder: telemetry totals are stored as growth since the last flush', () => {
  const d = db();
  const r = new UsageRecorder(d, NOW - 15_000);
  r.observeSessions([session({ id: 'otel-1', tokens: 1000, cost: 0.1 })]);
  r.flush(NOW);
  r.observeSessions([session({ id: 'otel-1', tokens: 1500, cost: 0.15 })]);
  r.flush(NOW + 15_000);
  r.flush(NOW + 30_000); // no growth → nothing added
  const rep = queryUsage(d, '24h', NOW + 30_000);
  assert.equal(rep.totals.all, 1500);
  assert.ok(Math.abs(rep.totalCost - 0.15) < 1e-9);
  assert.equal(rep.byKind[0].name, 'claude');
  assert.equal(rep.byKind[0].sessions, 1);
});

test('recorder: working time, machine averages and the hourly series', () => {
  const d = db();
  const r = new UsageRecorder(d, NOW - 15_000);
  r.observeSessions([session({ id: 'a', kind: 'opencode', state: 'working' }), session({ id: 'b', kind: 'opencode', state: 'idle' })]);
  r.observeMachine({ cpu: 20, mem: 50, gpu: null });
  r.observeMachine({ cpu: 40, mem: 70, gpu: 10 });
  r.flush(NOW);
  const rep = queryUsage(d, '24h', NOW);
  assert.equal(rep.series.length, 24);
  const last = rep.series[rep.series.length - 1];
  assert.equal(last.workingS, 15); // one working session × 15 s
  assert.equal(last.cpu, 30);
  assert.equal(last.mem, 60);
  assert.equal(rep.byKind.find((k) => k.name === 'opencode')?.workingS, 15);
});

test('queryUsage: by-model breakdown sorted by tokens; empty history is well-formed', () => {
  const d = db();
  assert.equal(queryUsage(d, '7d', NOW).since, null);
  const r = new UsageRecorder(d, NOW);
  r.observeSessions([
    session({ id: 'x', model: 'claude-sonnet-4-5', usage: { key: 'claude:x', buckets: [{ bucket: NOW - HOUR_MS, model: 'claude-sonnet-4-5', tokens: 50, cost: 0 }] } }),
    session({ id: 'y', model: 'claude-opus-4-5', usage: { key: 'claude:y', buckets: [{ bucket: NOW - 2 * HOUR_MS, model: 'claude-opus-4-5', tokens: 90, cost: 0 }] } }),
  ]);
  r.flush(NOW);
  const rep = queryUsage(d, '7d', NOW);
  assert.deepEqual(rep.byModel.map((m) => [m.name, m.tokens]), [['claude-opus-4-5', 90], ['claude-sonnet-4-5', 50]]);
  assert.equal(rep.series.length, 7);
  assert.equal(rep.series[6].tokens, 140); // both today
});

test('rangeBuckets: 24 hours ending now; days start at local midnight', () => {
  const h = rangeBuckets('24h', NOW);
  assert.equal(h.length, 24);
  assert.equal(h[23], Math.floor(NOW / HOUR_MS) * HOUR_MS);
  const d = rangeBuckets('30d', NOW);
  assert.equal(d.length, 30);
  assert.equal(d[29], dayStart(NOW));
  assert.ok(d.every((x, i) => i === 0 || x > d[i - 1]));
});

test('usageDbPath honours HIVEMON_DB, XDG_DATA_HOME and HIVEMON_HISTORY=0', () => {
  assert.equal(usageDbPath({ HIVEMON_DB: '/tmp/x.db' }), '/tmp/x.db');
  assert.equal(usageDbPath({ XDG_DATA_HOME: '/data' }), '/data/hivemon/usage.db');
  assert.equal(usageDbPath({ HIVEMON_HISTORY: '0', HIVEMON_DB: '/tmp/x.db' }), null);
});

test('barChart scales to the peak, keeps small values visible, fills the width', () => {
  const { rows, colW } = barChart([0, 1, 100], 9, 4);
  assert.equal(colW, 3);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.length === 9));
  assert.equal(rows[0].slice(6, 8), '██'); // peak reaches the top
  assert.equal(rows[3].slice(0, 2), '  '); // zero stays empty
  assert.equal(rows[3].slice(3, 5), '▁▁'); // tiny value still shows
});

test('axisLine places labels at their columns and skips collisions', () => {
  assert.equal(axisLine(['00', '01', '02', '03'], 3, 12), '00 01 02 03 ');
  assert.equal(axisLine(['Mon', 'Tue', 'Wed'], 2, 8), 'Mon Wed ');
  assert.equal(fmtDuration(0), '—');
  assert.equal(fmtDuration(3 * 3600 + 12 * 60), '3h 12m');
});

test('queryUsage: usage from an agent that reports no cost is unpriced, not $0', () => {
  const d = db();
  const r = new UsageRecorder(d, NOW);
  r.observeSessions([
    session({ id: 'c', kind: 'claude', model: 'claude-opus-4-5', usage: { key: 'claude:c', buckets: [{ bucket: NOW - HOUR_MS, model: 'claude-opus-4-5', tokens: 90, cost: 0.2 }] } }),
    session({ id: 'd', kind: 'docent', model: 'qwen3.5-4b', usage: { key: 'docent:d', buckets: [{ bucket: NOW - HOUR_MS, model: 'qwen3.5-4b', tokens: 50, cost: 0 }] } }),
  ]);
  r.flush(NOW);
  const rep = queryUsage(d, '7d', NOW);
  assert.deepEqual(rep.byKind.map((k) => [k.name, k.priced]), [['claude', true], ['docent', false]]);
  assert.deepEqual(rep.byModel.map((m) => [m.name, m.priced]), [['claude-opus-4-5', true], ['qwen3.5-4b', false]]);
});
