import type { AgentSession } from './agents.js';

/**
 * Sound when an agent becomes blocked (waiting on you, or stopped on an
 * error). hivemon rings the terminal bell, so the terminal's own setting
 * decides what it sounds like: a beep, a flash, a badge, or nothing.
 */

/** BEL: the terminal bell */
export const BELL = '\x07';

/** at most one ring in this window, however many agents block at once */
export const BELL_GAP_MS = 3000;

/** Sound is on unless --no-sound or HIVEMON_SOUND=0/off/false. */
export function soundEnabled(args: string[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (args.includes('--no-sound')) return false;
  const v = (env.HIVEMON_SOUND ?? '').trim().toLowerCase();
  return !(v === '0' || v === 'off' || v === 'false' || v === 'no');
}

export interface BellState {
  /** ids blocked at the last check */
  blocked: Set<string>;
  /** when the bell last rang, ms */
  rangAt: number;
}

export const initialBellState = (): BellState => ({ blocked: new Set(), rangAt: -Infinity });

/**
 * Fold the current sessions into the bell state. Rings when a session is
 * blocked that wasn't at the last check (a new block, or one that went back
 * to working and blocked again), at most once per BELL_GAP_MS.
 */
export function checkBell(
  prev: BellState,
  sessions: readonly AgentSession[],
  nowMs: number
): { state: BellState; ring: boolean } {
  const blocked = new Set(sessions.filter((s) => s.state === 'blocked').map((s) => s.id));
  const fresh = [...blocked].some((id) => !prev.blocked.has(id));
  const ring = fresh && nowMs - prev.rangAt >= BELL_GAP_MS;
  return { state: { blocked, rangAt: ring ? nowMs : prev.rangAt }, ring };
}
