import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { AgentKind } from './agents.js';

const execFileAsync = promisify(execFile);

/** The environment variables that decide where an agent's telemetry goes. */
const OTEL_VARS = [
  'CLAUDE_CODE_ENABLE_TELEMETRY',
  'DOCENT_ENABLE_TELEMETRY',
  'OTEL_METRICS_EXPORTER',
  'OTEL_LOGS_EXPORTER',
  'OTEL_EXPORTER_OTLP_PROTOCOL',
  'OTEL_EXPORTER_OTLP_METRICS_PROTOCOL',
  'OTEL_EXPORTER_OTLP_LOGS_PROTOCOL',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
  'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT',
] as const;

export type TelemetryEnv = Partial<Record<(typeof OTEL_VARS)[number], string>>;

/** The switch each agent kind checks before exporting anything, or null when
 *  its telemetry never stands in for its pid row. Docent follows Claude Code's
 *  convention under its own name. opencode has no switch: it exports its own
 *  internal logs and traces whenever OTEL_EXPORTER_OTLP_ENDPOINT is set, with
 *  no metrics and none of the event names hivemon reads, so no telemetry row
 *  ever replaces its pid row. */
const ENABLE_VAR: Record<AgentKind, 'CLAUDE_CODE_ENABLE_TELEMETRY' | 'DOCENT_ENABLE_TELEMETRY' | null> = {
  claude: 'CLAUDE_CODE_ENABLE_TELEMETRY',
  docent: 'DOCENT_ENABLE_TELEMETRY',
  opencode: null,
};

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);

/** Does one signal (metrics or logs) of this environment land on hivemon's
 *  receiver? It must use an otlp exporter over http/json, to an endpoint on
 *  loopback at hivemon's port. An unset endpoint is OTLP's default,
 *  http://localhost:4318. */
function signalReaches(env: TelemetryEnv, signal: 'METRICS' | 'LOGS', port: number): boolean {
  const exporter = env[`OTEL_${signal}_EXPORTER`] ?? '';
  if (!exporter.split(',').map((s) => s.trim()).includes('otlp')) return false;
  const protocol = env[`OTEL_EXPORTER_OTLP_${signal}_PROTOCOL`] ?? env.OTEL_EXPORTER_OTLP_PROTOCOL;
  if (protocol !== 'http/json') return false;
  const endpoint =
    env[`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`] ?? env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318';
  try {
    const url = new URL(endpoint);
    const p = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return LOOPBACK.has(url.hostname) && p === port;
  } catch {
    return false;
  }
}

/** Is this agent's telemetry actually reaching hivemon (so its telemetry row,
 *  not a discovered pid row, represents it)? The agent's own switch
 *  (CLAUDE_CODE_ENABLE_TELEMETRY=1, DOCENT_ENABLE_TELEMETRY=1) must be on, and
 *  alone it is not enough: without an exporter pointed at hivemon no telemetry
 *  row ever appears, and hiding the pid row would drop the session. */
export function telemetryReachesHivemon(env: TelemetryEnv, port: number, kind: AgentKind): boolean {
  const enable = ENABLE_VAR[kind];
  if (!enable || env[enable] !== '1') return false;
  return signalReaches(env, 'METRICS', port) || signalReaches(env, 'LOGS', port);
}

/** Pull the telemetry variables out of `ps -wwE` output or a
 *  NUL-separated /proc/<pid>/environ. */
export function parseTelemetryEnv(raw: string): TelemetryEnv {
  const env: TelemetryEnv = {};
  for (const name of OTEL_VARS) {
    const m = new RegExp(`(?:^|[\\s\\0])${name}=([^\\s\\0]*)`).exec(raw);
    if (m) env[name] = m[1];
  }
  return env;
}

/** Does this agent process export telemetry to hivemon's receiver on
 *  `port`? macOS: `ps -wwE` prints the environment after the command;
 *  Linux: /proc/<pid>/environ. */
export async function agentExportsTelemetry(pid: number, port: number, kind: AgentKind): Promise<boolean> {
  try {
    const raw = process.platform === 'darwin'
      ? (await execFileAsync('ps', ['-wwE', '-o', 'command=', '-p', String(pid)])).stdout
      : await readFile(`/proc/${pid}/environ`, 'utf8');
    return telemetryReachesHivemon(parseTelemetryEnv(raw), port, kind);
  } catch {
    return false;
  }
}
