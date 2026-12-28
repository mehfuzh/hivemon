/**
 * Backfill usage history from Claude Code's transcripts on disk, so the
 * Activity calendar and Usage view show past days the first time hivemon
 * runs — not only the sessions it happened to watch live.
 *
 * Each transcript is imported with the same key and per-minute buckets the
 * live recorder uses (REPLACE), so importing and live recording never
 * double count. Files are re-read only when their size or mtime changed.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { projectsDir, readTranscript } from './collectors/claude.js';
import type { SqlDb } from './usage-db.js';

const yieldToUi = () => new Promise<void>((r) => setImmediate(r));

export interface ImportResult {
  scanned: number;
  imported: number;
}

/** Import new or changed transcripts. Yields between files so the UI keeps
 *  drawing; `shouldStop` lets the caller abandon it (e.g. on exit). */
export async function importTranscripts(
  db: SqlDb,
  dir = projectsDir(),
  shouldStop: () => boolean = () => false,
  nowMs = Date.now()
): Promise<ImportResult> {
  const result: ImportResult = { scanned: 0, imported: 0 };
  let projects: string[];
  try { projects = await readdir(dir); } catch { return result; }

  const seen = db.prepare('SELECT mtime, size FROM transcript_import WHERE file = ?');
  const mark = db.prepare(
    `INSERT INTO transcript_import (file, mtime, size) VALUES (?, ?, ?)
     ON CONFLICT(file) DO UPDATE SET mtime = excluded.mtime, size = excluded.size`
  );
  const put = db.prepare(
    `INSERT INTO agent_usage (source, bucket, kind, model, tokens, cost) VALUES (?, ?, 'claude', ?, ?, ?)
     ON CONFLICT(source, bucket, model) DO UPDATE SET tokens = excluded.tokens, cost = excluded.cost`
  );

  for (const project of projects) {
    let files: string[];
    try { files = await readdir(path.join(dir, project)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      if (shouldStop()) return result;
      const file = path.join(dir, project, f);
      result.scanned++;
      const st = await stat(file).catch(() => null);
      if (!st) continue;
      const prev = seen.get(file) as { mtime: number; size: number } | undefined;
      if (prev && prev.mtime === st.mtimeMs && prev.size === st.size) continue;
      const snap = await readTranscript(file, nowMs);
      const key = `claude:${path.basename(f, '.jsonl')}`;
      db.exec('BEGIN');
      try {
        for (const b of snap?.buckets ?? []) put.run(key, b.bucket, b.model ?? '', b.tokens, b.cost);
        mark.run(file, st.mtimeMs, st.size);
        db.exec('COMMIT');
        result.imported++;
      } catch {
        db.exec('ROLLBACK');
      }
      await yieldToUi();
    }
  }
  return result;
}
