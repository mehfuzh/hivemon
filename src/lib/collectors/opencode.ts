/**
 * Live status for opencode sessions, from opencode's own local HTTP server.
 *
 * opencode exposes GET /session/status (desktop/older API) and
 * GET /api/session/status (newer HttpApi surface): a map of
 * sessionID → { type: 'busy' | 'idle' | 'retry' }, plus GET /permission and
 * GET /question for anything waiting on the user. We poll them into the
 * discovery `pid:` rows so opencode shows real activity without telemetry.
 * Only processes started with --port (or a HIVEMON_OPENCODE_PORT override)
 * have a server we can reach. Newer builds may gate routes behind auth
 * (401) — then the row stays idle-only, exactly like discovery. Parsing
 * is pure, plus one small fetch.
 */
import type { AgentState } from '../agents.js';
import type { Collector } from './types.js';

/** Port of an opencode process's server: HIVEMON_OPENCODE_PORT wins, then
 *  its --port flag (in command or params). Null when neither gives one:
 *  opencode picks a random port by default (--port 0), and a plain TUI
 *  serves nothing over TCP at all, so there is no default to guess. Guessing
 *  4096 made every portless opencode copy the state of whichever process
 *  happened to own that port.
 *  (The pre-rename ATOP_OPENCODE_PORT and QTOP_OPENCODE_PORT still work.) */
export function opencodePort(args: string, env: NodeJS.ProcessEnv = process.env): number | null {
  const override = Number(env.HIVEMON_OPENCODE_PORT ?? env.ATOP_OPENCODE_PORT ?? env.QTOP_OPENCODE_PORT);
  if (Number.isFinite(override) && override > 0) return override;
  const m = /--port[= ](\d+)/.exec(args);
  const flag = m ? Number(m[1]) : 0;
  return flag > 0 ? flag : null;
}

export interface OpencodeStatus {
  state: AgentState;
  /** activity hint for the row ('busy' / 'retry' / 'approval' / 'question'), null when quiet */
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

/** GET a JSON route on an opencode server. Null when it can't be read
 *  (unreachable, timed out, not JSON); `auth` when the server wants a login. */
async function getJson(port: number, route: string, timeoutMs: number): Promise<unknown | 'auth' | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { signal: ctrl.signal });
    if (res.status === 401 || res.status === 403) return 'auth';
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null; // server not there / timed out / not JSON
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a /permission or /question reply lists anything pending. */
const hasPending = (payload: unknown): boolean => Array.isArray(payload) && payload.length > 0;

/** Poll one opencode server, trying both status route shapes. Auth-gated
 *  (401/403), unreachable or non-opencode servers return null — never throw.
 *  A pending permission or question wins over the status map, which only
 *  says busy while opencode waits on the user: each opencode serves just
 *  its own sessions, so anything pending belongs to this process. */
export async function fetchOpencodeStatus(
  port: number,
  timeoutMs = 1500
): Promise<OpencodeStatus | null> {
  const [permissions, questions] = await Promise.all([
    getJson(port, '/permission', timeoutMs),
    getJson(port, '/question', timeoutMs),
  ]);
  for (const route of ['/session/status', '/api/session/status']) {
    const payload = await getJson(port, route, timeoutMs);
    if (payload === 'auth') return null; // auth-gated: discovery-only
    const status = payload === null ? null : stateFromStatus(payload);
    if (!status) continue; // route not on this version — try the other shape
    if (hasPending(permissions)) return { state: 'blocked', event: 'approval' };
    if (hasPending(questions)) return { state: 'blocked', event: 'question' };
    return status;
  }
  return null;
}

/** The opencode collector: polls the process's own status server. */
export const opencodeCollector: Collector = {
  async snapshot(ctx) {
    const port = opencodePort(ctx.command, ctx.env);
    if (port === null) return null; // no known server: the row stays as discovered
    const status = await fetchOpencodeStatus(port);
    return status ? { state: status.state, lastEvent: status.event } : null;
  },
  forget() { /* no per-process cache */ },
};
