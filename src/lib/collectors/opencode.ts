/**
 * Live status for opencode sessions, from opencode's own local HTTP server.
 *
 * opencode exposes GET /session/status (desktop/older API) and
 * GET /api/session/status (newer HttpApi surface): a map of
 * sessionID → { type: 'busy' | 'idle' | 'retry' }. We poll it into the
 * discovery `pid:` rows so opencode shows real activity without telemetry.
 * Newer builds may gate routes behind auth (401) — then the row stays
 * idle-only, exactly like discovery. Parsing is pure; one small fetch.
 */
import type { AgentSession, AgentState } from '../agents.js';

export const DEFAULT_OPENCODE_PORT = 4096;

/** Port of an opencode process's server: HIVEMON_OPENCODE_PORT wins, then
 *  its --port flag (in command or params), then the default 4096.
 *  (The pre-rename ATOP_OPENCODE_PORT and QTOP_OPENCODE_PORT still work.) */
export function opencodePort(args: string, env: NodeJS.ProcessEnv = process.env): number {
  const override = Number(env.HIVEMON_OPENCODE_PORT ?? env.ATOP_OPENCODE_PORT ?? env.QTOP_OPENCODE_PORT);
  if (Number.isFinite(override) && override > 0) return override;
  const m = /--port[= ](\d+)/.exec(args);
  const flag = m ? Number(m[1]) : 0;
  return flag > 0 ? flag : DEFAULT_OPENCODE_PORT;
}

export interface OpencodeStatus {
  state: AgentState;
  /** activity hint for the row ('busy' / 'retry'), null when quiet */
  event: string | null;
}

/** Fold a /session/status payload into one row state: any busy session →
 *  working, a retrying one → blocked (waiting out an API error), all quiet
 *  → idle. An empty map means no sessions yet (idle); anything that isn't
 *  a status map at all returns null (unusable — keep discovery state). */
export function stateFromStatus(payload: unknown): OpencodeStatus | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const types: string[] = [];
  for (const v of Object.values(obj)) {
    const t = v && typeof v === 'object' ? (v as Record<string, unknown>).type : undefined;
    if (typeof t === 'string') types.push(t);
  }
  if (types.length === 0) {
    return Object.keys(obj).length === 0 ? { state: 'idle', event: null } : null;
  }
  if (types.includes('busy')) return { state: 'working', event: 'busy' };
  if (types.includes('retry')) return { state: 'blocked', event: 'retry' };
  return { state: 'idle', event: null };
}

/** Poll one opencode server, trying both route shapes. Auth-gated (401/403),
 *  unreachable or non-opencode servers return null — never throw. */
export async function fetchOpencodeStatus(
  port: number,
  timeoutMs = 1500
): Promise<OpencodeStatus | null> {
  for (const path of ['/session/status', '/api/session/status']) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: ctrl.signal });
      if (res.status === 401 || res.status === 403) return null; // auth-gated: discovery-only
      if (!res.ok) continue; // route not on this version — try the other shape
      const status = stateFromStatus(await res.json());
      if (status) return status;
    } catch { /* server not there / timed out — fall through */ }
    finally { clearTimeout(timer); }
  }
  return null;
}

/** Apply a polled status to the process-discovered row for this pid.
 *  Telemetry rows and other kinds are never touched. */
export function applyOpencodeStatus(
  sessions: Map<string, AgentSession>,
  pid: number,
  status: OpencodeStatus,
  nowMs = Date.now()
): void {
  const s = sessions.get(`pid:${pid}`);
  if (!s || s.kind !== 'opencode') return;
  s.state = status.state;
  s.lastEvent = status.event;
  s.lastActivityAt = nowMs;
}
