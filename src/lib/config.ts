import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DEFAULT_OTLP_PORT } from './otlp-server.js';

/**
 * hivemon's settings, in ${XDG_CONFIG_HOME:-~/.config}/hivemon/config.json.
 *
 * The file holds only what the user chose: a missing file or key means "use
 * the built-in default", so changing a default in a release reaches everyone
 * who never overrode it. Precedence is flag > env var > config.json > default.
 */

export interface Config {
  /** loopback port of the OTLP receiver, and the endpoint env.sh exports */
  otlpPort?: number;
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(base, 'hivemon');
}

export const configFile = (env: NodeJS.ProcessEnv = process.env) => path.join(configDir(env), 'config.json');

/** The saved settings; {} when there is no file. Throws on unreadable JSON. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  let text: string;
  try {
    text = readFileSync(configFile(env), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${configFile(env)} must hold a JSON object`);
  }
  const cfg: Config = {};
  const port = (raw as Record<string, unknown>).otlpPort;
  if (validPort(port)) cfg.otlpPort = port;
  return cfg;
}

/** loadConfig for callers that should keep running on a broken file. */
export function loadConfigQuiet(env: NodeJS.ProcessEnv = process.env): Config {
  try {
    return loadConfig(env);
  } catch {
    return {};
  }
}

/** Merge `patch` into config.json, keeping keys hivemon doesn't know about. */
export async function saveConfig(patch: Config, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const file = configFile(env);
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ ...current, ...patch }, null, 2) + '\n');
}

export function validPort(p: unknown): p is number {
  return typeof p === 'number' && Number.isInteger(p) && p > 0 && p < 65536;
}

/** OTLP port from the environment alone (HIVEMON_OTLP_PORT and legacy names). */
export function envOtlpPort(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const n = Number(env.HIVEMON_OTLP_PORT ?? env.ATOP_OTLP_PORT ?? env.QTOP_OTLP_PORT);
  return validPort(n) ? n : undefined;
}

/** The port the receiver listens on: env var > config.json > default. */
export function otlpPort(env: NodeJS.ProcessEnv = process.env, cfg: Config = loadConfigQuiet(env)): number {
  return envOtlpPort(env) ?? cfg.otlpPort ?? DEFAULT_OTLP_PORT;
}
