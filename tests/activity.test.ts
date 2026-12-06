import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { activityCells, cellsFor, hourAxis, levelFor, levelThresholds, topKind } from '../src/lib/activity.js';
import { dayStart, openUsageDb, queryUsage, UsageRecorder, weekTokens } from '../src/lib/usage-db.js';
import { importTranscripts } from '../src/lib/usage-import.js';
import type { AgentSession } from '../src/lib/agents.js';

// a Thursday, local noon
const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();
const day = (offset: number) => { const d = new Date(NOW); d.setDate(d.getDate() + offset); return dayStart(d.getTime()); };

test('activityCells: connected cells fill the row; today has now/future cells', () => {
  const q = (marks: Record<number, number>) => Array.from({ length: 96 }, (_, i) => marks[i] ?? 0);
  const week = [
    { start: day(-1), q: q({ 0: 10, 95: 40 }) },
    { start: day(0), q: q({ 4: 5 }) }, // 01:00 today
  ];
  const rows = activityCells(week, 48, NOW); // 30 min per cell; NOW is 12:00
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.length === 48));
  assert.equal(rows[0][0].tokens, 10);
  assert.equal(rows[0][47].tokens, 40);
  assert.equal(rows[1][2].tokens, 5);
  assert.equal(rows[1][24].now, true);   // 12:00–12:30
  assert.equal(rows[1][25].future, true);
  assert.equal(rows[0][47].level, 4);
  // wider than 96 cells: steps repeat rather than leave gaps
  assert.equal(activityCells(week, 120, NOW)[0].length, 120);
});

test('levels are quartiles of active cells; zero stays level 0', () => {
  const th = levelThresholds([0, 1, 2, 3, 4, 1000]);
  assert.equal(levelFor(0, th), 0);
  assert.equal(levelFor(1, th), 1);
  assert.equal(levelFor(1000, th), 4);
  assert.ok(levelFor(3, th) >= 2);
  assert.deepEqual(levelThresholds([0, 0]), [0, 0, 0]);
});

test('cellsFor fills the width; hourAxis labels sit over their columns', () => {
  assert.deepEqual(cellsFor(38), { cells: 27, totals: true });
  assert.deepEqual(cellsFor(18), { cells: 14, totals: false });
  const axis = hourAxis(24, 28);
  assert.equal(axis.length, 28);
  assert.equal(axis.slice(4, 6), '00');
  assert.equal(axis.slice(10, 12), '06');
  assert.equal(axis.slice(16, 18), '12');
});

test('weekTokens sums 15-minute steps per local day, oldest first', () => {
  const db = openUsageDb(':memory:')!;
  const s: AgentSession = {
    id: 'x', kind: 'claude', model: 'm', state: 'idle', tokens: 0, cost: 0, cwd: null,
    startedAt: NOW, lastActivityAt: NOW, lastEvent: null, commits: 0, prs: 0,
    usage: { key: 'claude:x', buckets: [
      { bucket: day(0) + 3_600_000 + 20 * 60_000, model: 'm', tokens: 7, cost: 0 }, // 01:20 today
      { bucket: day(-2) + 60_000, model: 'm', tokens: 5, cost: 0 },
    ] },
  };
  const r = new UsageRecorder(db, NOW);
  r.observeSessions([s]);
  r.flush(NOW);
  const w = weekTokens(db, 7, NOW);
  assert.equal(w.length, 7);
  assert.equal(w[6].start, day(0));
  assert.equal(w[6].q[5], 7); // 01:15–01:30
  assert.equal(w[4].q[0], 5);
  assert.deepEqual(w[6].kinds?.[5], { claude: 7 }); // who used them, for colour
  assert.equal(w[6].kinds?.[0], undefined);
});

test('activity cells take the colour of the agent with the most tokens', () => {
  const q = (marks: Record<number, number>) => Array.from({ length: 96 }, (_, i) => marks[i] ?? 0);
  const kinds = Array(96).fill(undefined);
  kinds[0] = { claude: 3, opencode: 10 };
  kinds[1] = { claude: 20 };
  kinds[4] = { docent: 5 };
  const rows = activityCells([{ start: day(-1), q: q({ 0: 13, 1: 20, 4: 5 }), kinds }], 48, NOW);
  assert.equal(rows[0][0].kind, 'claude'); // 00:00–00:30: claude 23 vs opencode 10
  assert.equal(rows[0][2].kind, 'docent');
  assert.equal(rows[0][1].kind, undefined); // no usage
  assert.equal(topKind({}), undefined);
  assert.equal(topKind({ a: 1, b: 2 }), 'b');
});

test('importTranscripts backfills once, skips unchanged files, agrees with live recording', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hivemon-import-'));
  try {
    await mkdir(path.join(dir, '-proj'));
    const file = path.join(dir, '-proj', 'sess-1.jsonl');
    const msg = (ts: string) => JSON.stringify({ type: 'assistant', timestamp: ts, requestId: 'r1',
      message: { id: 'm1', model: 'claude-opus-4-5', stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 2 } } });
    await writeFile(file, [msg('2026-11-20T10:00:00Z'), msg('2026-11-20T10:00:01Z')].join('\n'));
    const db = openUsageDb(':memory:')!;
    assert.deepEqual(await importTranscripts(db, dir, () => false, NOW), { scanned: 1, imported: 1 });
    assert.deepEqual(await importTranscripts(db, dir, () => false, NOW), { scanned: 1, imported: 0 });
    assert.equal(queryUsage(db, '30d', NOW).totals.all, 42);
    // the live recorder writing the same transcript key does not double count
    const r = new UsageRecorder(db, NOW);
    r.observeSessions([{ id: 'pid:1', kind: 'claude', model: null, state: 'idle', tokens: 42, cost: 0, cwd: null,
      startedAt: NOW, lastActivityAt: NOW, lastEvent: null, commits: 0, prs: 0,
      usage: { key: 'claude:sess-1', buckets: [{ bucket: Date.parse('2026-11-20T10:00:00Z'), model: 'claude-opus-4-5', tokens: 42, cost: 0 }] } }]);
    r.flush(NOW);
    assert.equal(queryUsage(db, '30d', NOW).totals.all, 42);
    // a changed file is re-imported
    await writeFile(file, msg('2026-11-20T10:00:00Z') + '\n' + JSON.stringify({ type: 'assistant', timestamp: '2026-11-21T09:00:00Z', requestId: 'r2',
      message: { id: 'm2', model: 'claude-opus-4-5', stop_reason: 'end_turn', usage: { output_tokens: 8 } } }));
    await utimes(file, new Date(), new Date(Date.now() + 5000));
    assert.equal((await importTranscripts(db, dir, () => false, NOW)).imported, 1);
    assert.equal(queryUsage(db, '30d', NOW).totals.all, 50);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
