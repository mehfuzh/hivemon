/**
 * Usage history in a local SQLite file: agent tokens/cost per minute, how
 * long agents spent working, and machine load — so the Usage view can show
 * usage over time, not just this moment.
 *
 * Built on Node's own `node:sqlite` (no native module to compile). Where it
 * is missing (Node < 22.5) history is simply off; hivemon runs as before.
 * Everything stays local: ~/.local/share/hivemon/usage.db by default,
 * HIVEMON_DB to move it, HIVEMON_HISTORY=0 to turn it off.
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { PRICED_KINDS, type AgentKind, type AgentSession } from './agents.js';
import { MINUTE_MS } from './collectors/base.js';

/** The slice of node:sqlite's DatabaseSync we use (keeps types portable). */
export interface SqlDb {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
  };
  close(): void;
}

export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** rows older than this are pruned on open */
export const RETAIN_MS = 180 * DAY_MS;

export const minuteOf = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

/** Where the history lives, or null when turned off. */
export function usageDbPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const off = (env.HIVEMON_HISTORY ?? '').toLowerCase();
  if (off === '0' || off === 'off' || off === 'false') return null;
  if (env.HIVEMON_DB) return env.HIVEMON_DB;
  const data = env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share');
  return path.join(data, 'hivemon', 'usage.db');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_usage (
  source TEXT NOT NULL,      -- session key: claude:<id> transcript or telemetry session id
  bucket INTEGER NOT NULL,   -- minute start, ms since epoch
  kind TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  tokens REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (source, bucket, model)
);
CREATE INDEX IF NOT EXISTS agent_usage_bucket ON agent_usage(bucket);
CREATE TABLE IF NOT EXISTS agent_activity (
  bucket INTEGER NOT NULL,
  kind TEXT NOT NULL,
  working_s REAL NOT NULL DEFAULT 0,   -- session-seconds spent working
  PRIMARY KEY (bucket, kind)
);
CREATE TABLE IF NOT EXISTS machine (
  bucket INTEGER PRIMARY KEY,
  cpu REAL, mem REAL, gpu REAL,        -- averages over the minute, percent
  n INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transcript_import (
  file TEXT PRIMARY KEY,               -- transcript path already imported
  mtime REAL NOT NULL,
  size INTEGER NOT NULL
);`;

/** Open (and create) the history database; null when unavailable or off. */
export function openUsageDb(file: string | null = usageDbPath()): SqlDb | null {
  if (!file) return null;
  const sqlite = loadSqlite();
  if (!sqlite) return null;
  try {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    const db = new sqlite.DatabaseSync(file) as SqlDb;
    initUsageDb(db);
    return db;
  } catch {
    return null;
  }
}

export function initUsageDb(db: SqlDb, nowMs = Date.now()): void {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
  db.exec(SCHEMA);
  const cutoff = nowMs - RETAIN_MS;
  db.prepare('DELETE FROM agent_usage WHERE bucket < ?').run(cutoff);
  db.prepare('DELETE FROM agent_activity WHERE bucket < ?').run(cutoff);
  db.prepare('DELETE FROM machine WHERE bucket < ?').run(cutoff);
}

/** node:sqlite, loaded lazily; its one-time ExperimentalWarning (Node 22)
 *  would print over the full-screen UI, so it is swallowed. */
function loadSqlite(): { DatabaseSync: new (file: string) => unknown } | null {
  const emit = process.emitWarning;
  try {
    process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
      const msg = typeof w === 'string' ? w : w?.message ?? '';
      if (/sqlite/i.test(msg)) return;
      return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
    }) as typeof process.emitWarning;
    return createRequire(import.meta.url)('node:sqlite');
  } catch {
    return null;
  } finally {
    process.emitWarning = emit;
  }
}

export interface MachineSample { cpu: number; mem: number; gpu: number | null }

/**
 * Turns live state into history rows. Call observe*() as data arrives and
 * flush() every few seconds; everything since the last flush is written in
 * one transaction.
 *  - Claude transcript sessions write their per-minute buckets with REPLACE:
 *    idempotent, so restarts and re-reads never double count, and a
 *    session's earlier minutes are filled in the first time it is seen.
 *  - Telemetry sessions only report running totals; their growth since the
 *    last flush is added to the current minute.
 */
export class UsageRecorder {
  private lastTotals = new Map<string, { tokens: number; cost: number }>();
  private lastFlush: number;
  private writtenBuckets = new Map<string, string>();
  private machine = { cpu: 0, mem: 0, gpu: 0, gpuN: 0, n: 0 };
  private sessions: AgentSession[] = [];

  constructor(private db: SqlDb, nowMs = Date.now()) {
    this.lastFlush = nowMs;
  }

  observeSessions(sessions: AgentSession[]): void {
    this.sessions = sessions;
  }

  observeMachine(s: MachineSample): void {
    this.machine.cpu += s.cpu;
    this.machine.mem += s.mem;
    if (s.gpu != null) { this.machine.gpu += s.gpu; this.machine.gpuN++; }
    this.machine.n++;
  }

  flush(nowMs = Date.now()): void {
    const elapsedS = Math.max(0, Math.min(120, (nowMs - this.lastFlush) / 1000));
    this.lastFlush = nowMs;
    const minute = minuteOf(nowMs);
    const replace = this.db.prepare(
      `INSERT INTO agent_usage (source, bucket, kind, model, tokens, cost) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, bucket, model) DO UPDATE SET tokens = excluded.tokens, cost = excluded.cost, kind = excluded.kind`
    );
    const add = this.db.prepare(
      `INSERT INTO agent_usage (source, bucket, kind, model, tokens, cost) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, bucket, model) DO UPDATE SET tokens = tokens + excluded.tokens, cost = cost + excluded.cost`
    );
    const work = this.db.prepare(
      `INSERT INTO agent_activity (bucket, kind, working_s) VALUES (?, ?, ?)
       ON CONFLICT(bucket, kind) DO UPDATE SET working_s = working_s + excluded.working_s`
    );
    const mach = this.db.prepare(
      `INSERT INTO machine (bucket, cpu, mem, gpu, n) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         cpu = (cpu * n + excluded.cpu * excluded.n) / (n + excluded.n),
         mem = (mem * n + excluded.mem * excluded.n) / (n + excluded.n),
         gpu = CASE WHEN excluded.gpu IS NULL THEN gpu WHEN gpu IS NULL THEN excluded.gpu
                    ELSE (gpu * n + excluded.gpu * excluded.n) / (n + excluded.n) END,
         n = n + excluded.n`
    );

    this.db.exec('BEGIN');
    try {
      const working = new Map<AgentKind, number>();
      for (const s of this.sessions) {
        if (s.state === 'working') working.set(s.kind, (working.get(s.kind) ?? 0) + 1);
        if (s.usage) {
          for (const b of s.usage.buckets) {
            // skip buckets already written with the same numbers
            const k = `${s.usage.key}|${b.bucket}|${b.model ?? ''}`;
            const v = `${b.tokens}|${b.cost}`;
            if (this.writtenBuckets.get(k) === v) continue;
            replace.run(s.usage.key, b.bucket, s.kind, b.model ?? '', b.tokens, b.cost);
            this.writtenBuckets.set(k, v);
          }
          continue;
        }
        const prev = this.lastTotals.get(s.id) ?? { tokens: 0, cost: 0 };
        const dTokens = Math.max(0, s.tokens - prev.tokens);
        const dCost = Math.max(0, s.cost - prev.cost);
        this.lastTotals.set(s.id, { tokens: s.tokens, cost: s.cost });
        if (dTokens > 0 || dCost > 0) add.run(s.id, minute, s.kind, s.model ?? '', dTokens, dCost);
      }
      for (const [kind, n] of working) work.run(minute, kind, n * elapsedS);
      const m = this.machine;
      if (m.n > 0) {
        mach.run(minute, m.cpu / m.n, m.mem / m.n, m.gpuN ? m.gpu / m.gpuN : null, m.n);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.machine = { cpu: 0, mem: 0, gpu: 0, gpuN: 0, n: 0 };
    }
    // forget totals of sessions that are gone
    const live = new Set(this.sessions.map((s) => s.id));
    for (const id of this.lastTotals.keys()) if (!live.has(id)) this.lastTotals.delete(id);
    if (this.writtenBuckets.size > 50_000) this.writtenBuckets.clear();
  }
}

// ---------------------------------------------------------------- queries

export type UsageRange = '24h' | '7d' | '30d';
export const USAGE_RANGES: UsageRange[] = ['24h', '7d', '30d'];

export interface SeriesPoint {
  start: number;
  tokens: number;
  cost: number;
  workingS: number;
  cpu: number | null;
  mem: number | null;
}

export interface BreakdownRow {
  name: string;
  tokens: number;
  cost: number;
  /** some of the row's usage came from an agent that reports cost; otherwise
   *  its cost is unknown, not zero */
  priced: boolean;
  sessions: number;
  /** working time, seconds (by-agent rows only) */
  workingS?: number;
}

export interface UsageReport {
  range: UsageRange;
  /** hourly points for 24h, local-day points for 7d/30d, oldest first */
  series: SeriesPoint[];
  byKind: BreakdownRow[];
  byModel: BreakdownRow[];
  totals: { today: number; week: number; month: number; all: number };
  totalCost: number;
  /** first minute on record, or null when the history is empty */
  since: number | null;
}

/** Local-midnight of the day containing `ms`. */
export function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Bucket starts for a range, oldest first, ending with the current one. */
export function rangeBuckets(range: UsageRange, nowMs = Date.now()): number[] {
  if (range === '24h') {
    const cur = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
    return Array.from({ length: 24 }, (_, i) => cur - (23 - i) * HOUR_MS);
  }
  return dayStarts(range === '7d' ? 7 : 30, nowMs);
}

/** Local-midnight starts of the last `days` days, oldest first, ending today. */
export function dayStarts(days: number, nowMs = Date.now()): number[] {
  const out: number[] = [];
  let d = dayStart(nowMs);
  for (let i = 0; i < days; i++) {
    out.unshift(d);
    d = dayStart(d - 1); // previous local day (DST-safe)
  }
  return out;
}

const indexFor = (starts: number[], ms: number): number => {
  if (ms < starts[0]) return -1;
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= ms) lo = mid; else hi = mid - 1;
  }
  return lo;
};

export function queryUsage(db: SqlDb, range: UsageRange, nowMs = Date.now()): UsageReport {
  const starts = rangeBuckets(range, nowMs);
  const from = starts[0];
  const series: SeriesPoint[] = starts.map((start) => ({ start, tokens: 0, cost: 0, workingS: 0, cpu: null, mem: null }));

  // hourly sums are fine-grained enough for both hourly and local-day points
  type Hour = { h: number; v: number; c: number };
  const usage = db.prepare(
    `SELECT (bucket / ${HOUR_MS}) * ${HOUR_MS} AS h, SUM(tokens) AS v, SUM(cost) AS c
       FROM agent_usage WHERE bucket >= ? GROUP BY h`
  ).all(from) as Hour[];
  for (const r of usage) {
    const i = indexFor(starts, Number(r.h));
    if (i >= 0) { series[i].tokens += Number(r.v); series[i].cost += Number(r.c); }
  }
  const act = db.prepare(
    `SELECT (bucket / ${HOUR_MS}) * ${HOUR_MS} AS h, SUM(working_s) AS v
       FROM agent_activity WHERE bucket >= ? GROUP BY h`
  ).all(from) as Array<{ h: number; v: number }>;
  for (const r of act) {
    const i = indexFor(starts, Number(r.h));
    if (i >= 0) series[i].workingS += Number(r.v);
  }
  const mach = db.prepare(
    `SELECT (bucket / ${HOUR_MS}) * ${HOUR_MS} AS h, SUM(cpu * n) AS cpu, SUM(mem * n) AS mem, SUM(n) AS n
       FROM machine WHERE bucket >= ? GROUP BY h`
  ).all(from) as Array<{ h: number; cpu: number; mem: number; n: number }>;
  const acc = series.map(() => ({ cpu: 0, mem: 0, n: 0 }));
  for (const r of mach) {
    const i = indexFor(starts, Number(r.h));
    if (i < 0) continue;
    acc[i].cpu += Number(r.cpu); acc[i].mem += Number(r.mem); acc[i].n += Number(r.n);
  }
  acc.forEach((a, i) => {
    if (a.n > 0) { series[i].cpu = a.cpu / a.n; series[i].mem = a.mem / a.n; }
  });

  const breakdown = (col: 'kind' | 'model'): BreakdownRow[] =>
    (db.prepare(
      `SELECT ${col} AS name, SUM(tokens) AS tokens, SUM(cost) AS cost, COUNT(DISTINCT source) AS sessions,
              MAX(kind IN (${PRICED_KINDS.map(() => '?').join(', ')})) AS priced
         FROM agent_usage WHERE bucket >= ? GROUP BY ${col} ORDER BY tokens DESC`
    ).all(...PRICED_KINDS, from) as Array<Record<string, unknown>>).map((r) => ({
      name: String(r.name || '—'),
      tokens: Number(r.tokens),
      cost: Number(r.cost),
      priced: Number(r.priced) === 1,
      sessions: Number(r.sessions),
    }));
  const byKind = breakdown('kind');
  const working = db.prepare(
    'SELECT kind, SUM(working_s) AS s FROM agent_activity WHERE bucket >= ? GROUP BY kind'
  ).all(from) as Array<{ kind: string; s: number }>;
  for (const w of working) {
    const row = byKind.find((r) => r.name === w.kind);
    if (row) row.workingS = Number(w.s);
    else if (Number(w.s) > 0) byKind.push({ name: w.kind, tokens: 0, cost: 0, priced: PRICED_KINDS.includes(w.kind as AgentKind), sessions: 0, workingS: Number(w.s) });
  }

  const sumSince = (ms: number): number =>
    Number((db.prepare('SELECT COALESCE(SUM(tokens), 0) AS v FROM agent_usage WHERE bucket >= ?').get(ms) as { v: number }).v);
  const first = db.prepare(
    'SELECT MIN(b) AS b FROM (SELECT MIN(bucket) AS b FROM agent_usage UNION ALL SELECT MIN(bucket) FROM machine)'
  ).get() as { b: number | null };

  return {
    range,
    series,
    byKind,
    byModel: breakdown('model'),
    totals: {
      today: sumSince(dayStart(nowMs)),
      week: sumSince(rangeBuckets('7d', nowMs)[0]),
      month: sumSince(rangeBuckets('30d', nowMs)[0]),
      all: sumSince(0),
    },
    totalCost: series.reduce((a, p) => a + p.cost, 0),
    since: first?.b != null ? Number(first.b) : null,
  };
}

/** 15-minute steps per day */
export const QUARTERS = 96;
const QUARTER_MS = 15 * MINUTE_MS;

export interface DayQuarters {
  /** local midnight */
  start: number;
  /** tokens in each local 15-minute step of the day, 0..95 */
  q: number[];
  /** tokens per agent kind in each step (only steps with usage), for colour */
  kinds?: Array<Record<string, number> | undefined>;
}

/** Tokens per local 15 minutes for the last `days` days, oldest first,
 *  ending today — the Agent activity tile's data. */
export function weekTokens(db: SqlDb, days = 7, nowMs = Date.now()): DayQuarters[] {
  const starts = dayStarts(days, nowMs);
  const out: DayQuarters[] = starts.map((start) => ({
    start, q: Array<number>(QUARTERS).fill(0), kinds: Array(QUARTERS).fill(undefined),
  }));
  const rows = db.prepare(
    `SELECT (bucket / ${QUARTER_MS}) * ${QUARTER_MS} AS t, kind, SUM(tokens) AS v
       FROM agent_usage WHERE bucket >= ? GROUP BY t, kind`
  ).all(starts[0]) as Array<{ t: number; kind: string; v: number }>;
  for (const r of rows) {
    const t = Number(r.t);
    const i = indexFor(starts, t);
    if (i < 0) continue;
    const d = new Date(t);
    const qi = Math.min(QUARTERS - 1, d.getHours() * 4 + Math.floor(d.getMinutes() / 15));
    const v = Number(r.v);
    out[i].q[qi] += v;
    if (v > 0) {
      const k = (out[i].kinds![qi] ??= {});
      k[r.kind] = (k[r.kind] ?? 0) + v;
    }
  }
  return out;
}
