import { useEffect, useRef, useState } from 'react';
import type { AgentSession } from '../lib/agents.js';
import type { Sample } from '../lib/stats.js';
import {
  UsageRecorder, openUsageDb, queryUsage, usageDbPath, weekTokens,
  type DayQuarters, type SqlDb, type UsageRange, type UsageReport,
} from '../lib/usage-db.js';
import { importTranscripts } from '../lib/usage-import.js';

/** write what accumulated every this often */
const FLUSH_MS = 15_000;
/** refresh the open Usage view this often */
const REFRESH_MS = 10_000;
/** refresh the Agent activity tile this often */
const DAILY_MS = 60_000;
/** re-scan Claude's transcripts for new or changed files this often */
const IMPORT_MS = 5 * 60_000;

export interface UsageData {
  /** history is being recorded (SQLite available and not turned off) */
  enabled: boolean;
  /** database file, for the view's footer */
  file: string | null;
  /** latest report for the requested range, while the view is open */
  report: UsageReport | null;
  /** last 7 days in 15-minute steps, for the Agent activity tile */
  week: DayQuarters[];
  /** past transcripts are still being imported */
  importing: boolean;
}

/**
 * Record agent usage and machine load to the local history database while
 * hivemon runs, and query it for the Usage view. Recording keeps going when
 * the view is closed; pausing (space) pauses recording too.
 */
export function useUsage(
  sessions: AgentSession[],
  sample: Sample | null,
  paused: boolean,
  open: boolean,
  range: UsageRange
): UsageData {
  const db = useRef<SqlDb | null | undefined>(undefined);
  const recorder = useRef<UsageRecorder | null>(null);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [week, setWeek] = useState<DayQuarters[]>([]);
  const [importing, setImporting] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // open once; close (after a final flush) on exit
  useEffect(() => {
    const d = openUsageDb();
    db.current = d;
    if (!d) return;
    recorder.current = new UsageRecorder(d);
    setEnabled(true);
    const flush = () => {
      if (pausedRef.current) return;
      try { recorder.current?.flush(); } catch { /* history is best-effort */ }
    };
    const id = setInterval(flush, FLUSH_MS);

    // Agent activity: the last 7 days now and every minute
    let stopped = false;
    const refreshDaily = () => {
      if (stopped) return;
      try { setWeek(weekTokens(d, 7)); } catch { /* keep the last */ }
    };
    refreshDaily();
    const dailyId = setInterval(refreshDaily, DAILY_MS);

    // backfill from Claude's transcripts in the background, then keep up
    // with new ones; unchanged files are skipped, so later runs are cheap
    let running = false;
    const runImport = async () => {
      if (running || stopped || pausedRef.current) return;
      running = true;
      setImporting(true);
      try {
        await importTranscripts(d, undefined, () => stopped);
      } catch { /* best-effort */ } finally {
        running = false;
        if (!stopped) { setImporting(false); refreshDaily(); }
      }
    };
    const importStart = setTimeout(() => void runImport(), 1500); // after the splash
    const importId = setInterval(() => void runImport(), IMPORT_MS);

    const onExit = () => { stopped = true; flush(); try { d.close(); } catch { /* closing */ } };
    process.once('exit', onExit);
    return () => {
      clearInterval(id);
      clearInterval(dailyId);
      clearInterval(importId);
      clearTimeout(importStart);
      process.removeListener('exit', onExit);
      onExit();
      db.current = null;
      recorder.current = null;
    };
  }, []);

  useEffect(() => {
    if (!paused) recorder.current?.observeSessions(sessions);
  }, [sessions, paused]);

  useEffect(() => {
    if (!sample || paused || !recorder.current) return;
    const mem = sample.mem.total > 0 ? ((sample.mem.total - sample.mem.available) / sample.mem.total) * 100 : 0;
    recorder.current.observeMachine({ cpu: sample.cpu.currentLoad, mem, gpu: sample.gpu.util });
  }, [sample, paused]);

  useEffect(() => {
    if (!open || !enabled) return;
    const run = () => {
      const d = db.current;
      if (!d) return;
      try {
        if (!pausedRef.current) recorder.current?.flush(); // include the last few seconds
        setReport(queryUsage(d, range));
      } catch { /* keep the last report */ }
    };
    run();
    const id = setInterval(run, REFRESH_MS);
    return () => clearInterval(id);
  }, [open, enabled, range]);

  return { enabled, file: enabled ? usageDbPath() : null, report: open ? report : null, week, importing };
}
