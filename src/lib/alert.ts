import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { AgentSession } from './agents.js';

/**
 * Sound when an agent becomes blocked (waiting on you, or stopped on an
 * error). By default hivemon rings the terminal bell, so the terminal's own
 * setting decides what it sounds like: a beep, a flash, a badge, or nothing.
 * On macOS, HIVEMON_SOUND can name a system sound (Glass) to play instead.
 */

/** BEL: the terminal bell */
export const BELL = '\x07';

/** at most one ring in this window, however many agents block at once */
export const BELL_GAP_MS = 3000;

/** what plays when an agent blocks */
export type Sound =
  | { kind: 'off' }
  | { kind: 'bell' }
  /** a sound file played with afplay (macOS) */
  | { kind: 'file'; file: string };

/** where macOS keeps its alert sounds (Glass, Ping, Submarine, …) */
export const MAC_SOUNDS_DIR = '/System/Library/Sounds';

/**
 * The sound to play, from --no-sound and HIVEMON_SOUND:
 *   unset, 1, on, true, bell → the terminal bell
 *   0, off, false, no (or --no-sound) → nothing
 *   a macOS sound name (Glass) or a path to a sound file → that sound via
 *   afplay, on macOS only; anywhere else, or if the file is missing, the bell.
 */
export function soundSetting(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = existsSync
): Sound {
  if (args.includes('--no-sound')) return { kind: 'off' };
  const raw = (env.HIVEMON_SOUND ?? '').trim();
  const v = raw.toLowerCase();
  if (v === '0' || v === 'off' || v === 'false' || v === 'no') return { kind: 'off' };
  if (v === '' || v === '1' || v === 'on' || v === 'true' || v === 'bell') return { kind: 'bell' };
  if (platform !== 'darwin') return { kind: 'bell' };
  const file = raw.includes('/') ? raw : macSoundFile(raw, exists);
  return file && exists(file) ? { kind: 'file', file } : { kind: 'bell' };
}

/** /System/Library/Sounds/<Name>.aiff, matching the name in any case */
function macSoundFile(name: string, exists: (file: string) => boolean): string | null {
  const exact = path.join(MAC_SOUNDS_DIR, `${name}.aiff`);
  if (exists(exact)) return exact;
  const want = `${name.toLowerCase()}.aiff`;
  try {
    const hit = readdirSync(MAC_SOUNDS_DIR).find((f) => f.toLowerCase() === want);
    return hit ? path.join(MAC_SOUNDS_DIR, hit) : null;
  } catch {
    return null;
  }
}

/** Play the sound; falls back to the bell if afplay can't run. */
export function playSound(sound: Sound, out: NodeJS.WriteStream = process.stdout): void {
  if (sound.kind === 'off') return;
  if (sound.kind === 'bell') {
    out.write(BELL);
    return;
  }
  try {
    const child = spawn('afplay', [sound.file], { stdio: 'ignore' });
    child.on('error', () => out.write(BELL));
    child.unref();
  } catch {
    out.write(BELL);
  }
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
