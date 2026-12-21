/**
 * Antigravity CLI (`agy`) telemetry bridge for hivemon.
 *
 * Antigravity CLI does not natively emit OTLP/JSON matching `antigravity.*`,
 * so `hivemon setup` installs a `hooks.json` entry under
 * `~/.gemini/config/hooks.json` that runs `hivemon hook antigravity`.
 * On each lifecycle hook, this module:
 *  - maps the camelCase hook payload to `antigravity.*` OTLP/JSON log records
 *    (same `agent_state` / `user_prompt` / `tool_result` contract as docent
 *    and Claude Code) and POSTs them to `/v1/logs`
 *  - reads cumulative token counts per `{model, type}` from `transcriptPath`
 *    (deduplicated by `step_index`) and POSTs `antigravity.token.usage` with
 *    cumulative temporality to `/v1/metrics`
 *
 * Every network error is swallowed with a short timeout so hooks never block
 * or fail `agy`, and stdout always matches Antigravity's strict protojson
 * hook output contract.
 */
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { loadConfigQuiet } from './config.js';
import { DEFAULT_OTLP_PORT } from './otlp-server.js';
import type { OtlpAttr } from './otlp.js';

export const ANTIGRAVITY_HOOK_NAME = 'hivemon';
export const ANTIGRAVITY_HOOK_TIMEOUT_S = 5;
export const ANTIGRAVITY_POST_TIMEOUT_MS = 500;
const OTLP_AGGREGATION_CUMULATIVE = 2;

export interface AntigravityHookPayload {
  hookEventName?: string;
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  cwd?: string;
  invocationNum?: number;
  toolCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  error?: string;
  terminationReason?: string;
  fullyIdle?: boolean;
}

export interface AntigravityTokenBucket {
  model: string;
  type: 'input' | 'output' | 'cacheRead' | 'cacheCreation';
  tokens: number;
}

export interface AntigravityTranscriptUsage {
  model: string | null;
  buckets: AntigravityTokenBucket[];
}

const strAttr = (key: string, value: string): OtlpAttr => ({ key, value: { stringValue: value } });

const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

/** Fold an Antigravity `transcript.jsonl` into cumulative token counts per
 *  `{model, type}`. Lines are deduplicated by `step_index` (last line wins),
 *  matching Claude Code's message-id deduplication. */
export class AntigravityTokenFolder {
  private steps = new Map<string, {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheCreation: number;
  }>();
  private lastModel: string | null = null;
  private anon = 0;

  add(line: string): void {
    if (!line.trim()) return;
    let e: Record<string, unknown>;
    try { e = JSON.parse(line); } catch { return; }
    if (!e || typeof e !== 'object') return;
    if (typeof e.model === 'string' && e.model.trim()) this.lastModel = e.model.trim();
    const input = num(e.input_tokens);
    const output = num(e.output_tokens);
    const cacheRead = num(e.cache_read_tokens);
    const cacheCreation = num(e.cache_creation_tokens);
    if (input === 0 && output === 0 && cacheRead === 0 && cacheCreation === 0) return;
    const key = typeof e.step_index === 'number' || typeof e.step_index === 'string'
      ? `step:${e.step_index}`
      : `#${this.anon++}`;
    const model = typeof e.model === 'string' && e.model.trim()
      ? e.model.trim()
      : (this.lastModel ?? '');
    this.steps.set(key, { model, input, output, cacheRead, cacheCreation });
  }

  finish(): AntigravityTranscriptUsage {
    const totals = new Map<string, AntigravityTokenBucket>();
    const add = (model: string, type: AntigravityTokenBucket['type'], tokens: number) => {
      if (tokens <= 0) return;
      const k = `${model}\0${type}`;
      const prev = totals.get(k);
      if (prev) prev.tokens += tokens;
      else totals.set(k, { model, type, tokens });
    };
    for (const s of this.steps.values()) {
      add(s.model, 'input', s.input);
      add(s.model, 'output', s.output);
      add(s.model, 'cacheRead', s.cacheRead);
      add(s.model, 'cacheCreation', s.cacheCreation);
    }
    return { model: this.lastModel, buckets: [...totals.values()] };
  }
}

/** Parse a whole Antigravity transcript held in memory (tests, small files). */
export function parseAntigravityTokens(text: string): AntigravityTranscriptUsage {
  const f = new AntigravityTokenFolder();
  for (const line of text.split('\n')) f.add(line);
  return f.finish();
}

/** Stream an Antigravity transcript file line by line. Returns empty usage if unreadable. */
export async function readAntigravityTokens(file: string): Promise<AntigravityTranscriptUsage> {
  const f = new AntigravityTokenFolder();
  try {
    const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of lines) f.add(line);
  } catch {
    return { model: null, buckets: [] };
  }
  return f.finish();
}

/** Build the OTLP/JSON `/v1/logs` payload for one Antigravity hook payload.
 *  Returns null when there is no session id or no recognized hook event. */
export function buildAntigravityLogsPayload(
  payload: AntigravityHookPayload,
  opts: { eventName?: string; model?: string | null; nowMs?: number } = {}
): Record<string, unknown> | null {
  const sessionId = payload.conversationId?.trim();
  const eventName = (payload.hookEventName || opts.eventName || '').trim();
  if (!sessionId || !eventName) return null;

  const model = (payload.modelName && payload.modelName !== 'auto' ? payload.modelName : '') || opts.model || '';
  const cwd = payload.cwd || payload.workspacePaths?.[0] || '';
  const timeUnixNano = String(Math.round((opts.nowMs ?? Date.now()) * 1e6));

  const baseAttrs = (): OtlpAttr[] => {
    const attrs = [strAttr('session.id', sessionId)];
    if (model) attrs.push(strAttr('model', model));
    if (cwd) attrs.push(strAttr('cwd', cwd));
    return attrs;
  };

  const records: Array<{ timeUnixNano: string; body: { stringValue: string }; attributes: OtlpAttr[] }> = [];
  const push = (bare: string, extra: OtlpAttr[] = []) => {
    const full = `antigravity.${bare}`;
    records.push({
      timeUnixNano,
      body: { stringValue: full },
      attributes: [strAttr('event.name', bare), ...baseAttrs(), ...extra],
    });
  };

  switch (eventName) {
    case 'SessionStart':
      push('agent_state', [strAttr('state', 'idle'), strAttr('reason', 'ready')]);
      break;
    case 'PreInvocation':
      if (payload.invocationNum === 0) push('user_prompt');
      push('agent_state', [strAttr('state', 'working'), strAttr('reason', 'thinking')]);
      break;
    case 'PreToolUse': {
      const tool = payload.toolCall?.name?.trim();
      const extra = [
        strAttr('state', 'working'),
        strAttr('reason', tool ? `tool:${tool}` : 'tool'),
      ];
      if (tool) extra.push(strAttr('tool_name', tool));
      push('agent_state', extra);
      break;
    }
    case 'PostToolUse': {
      const tool = payload.toolCall?.name?.trim();
      const extra: OtlpAttr[] = [strAttr('success', payload.error ? 'false' : 'true')];
      if (tool) extra.push(strAttr('tool_name', tool));
      push('tool_result', extra);
      push('agent_state', [strAttr('state', 'working'), strAttr('reason', 'thinking')]);
      break;
    }
    case 'PostInvocation':
      push('agent_state', [strAttr('state', 'working'), strAttr('reason', 'thinking')]);
      break;
    case 'Stop': {
      const tr = payload.terminationReason ?? '';
      if (tr === 'ERROR') {
        push('agent_state', [strAttr('state', 'error'), strAttr('reason', 'turn_failed')]);
      } else if (tr === 'MAX_INVOCATIONS' || tr === 'MAX_FORCED_INVOCATIONS' || tr === 'MAX_TOKEN_BUDGET_EXCEEDED') {
        push('agent_state', [strAttr('state', 'blocked'), strAttr('reason', tr.toLowerCase())]);
      } else if (tr === 'USER_CANCELED') {
        push('agent_state', [strAttr('state', 'idle'), strAttr('reason', 'canceled')]);
      } else {
        push('agent_state', [strAttr('state', 'idle'), strAttr('reason', 'turn_done')]);
      }
      break;
    }
    default:
      return null;
  }

  return {
    resourceLogs: [{
      resource: { attributes: [strAttr('service.name', 'antigravity')] },
      scopeLogs: [{ logRecords: records }],
    }],
  };
}

/** Build the OTLP/JSON `/v1/metrics` payload with cumulative token sums.
 *  Returns null when there is no session id or no token buckets. */
export function buildAntigravityMetricsPayload(
  sessionId: string,
  usage: AntigravityTranscriptUsage,
  nowMs = Date.now()
): Record<string, unknown> | null {
  const id = sessionId.trim();
  if (!id || usage.buckets.length === 0) return null;
  const timeUnixNano = String(Math.round(nowMs * 1e6));
  const dataPoints = usage.buckets.map((b) => {
    const attributes = [strAttr('session.id', id), strAttr('type', b.type)];
    if (b.model) attributes.push(strAttr('model', b.model));
    return {
      timeUnixNano,
      asInt: String(Math.round(b.tokens)),
      attributes,
    };
  });
  return {
    resourceMetrics: [{
      resource: { attributes: [strAttr('service.name', 'antigravity')] },
      scopeMetrics: [{
        metrics: [{
          name: 'antigravity.token.usage',
          sum: {
            aggregationTemporality: OTLP_AGGREGATION_CUMULATIVE,
            isMonotonic: true,
            dataPoints,
          },
        }],
      }],
    }],
  };
}

/** Strict protojson stdout response for each Antigravity hook event.
 *  PreToolUse intentionally returns `{}` (no `decision`) so normal user
 *  permission prompts stay intact instead of auto-allowing tool calls. */
export function antigravityHookOutput(eventName?: string): Record<string, unknown> {
  if (eventName === 'Stop') return { decision: 'stop' };
  return {};
}

/** Resolve the loopback OTLP endpoint URL for a given signal (`logs` or `metrics`). */
export function otlpSignalUrl(
  signal: 'logs' | 'metrics',
  env: NodeJS.ProcessEnv = process.env,
  fallbackPort = loadConfigQuiet(env).otlpPort ?? DEFAULT_OTLP_PORT
): string {
  const key = signal === 'logs' ? 'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT' : 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT';
  if (env[key]) return env[key]!;
  const base = (env.OTEL_EXPORTER_OTLP_ENDPOINT || `http://127.0.0.1:${fallbackPort}`).replace(/\/+$/, '');
  return `${base}/v1/${signal}`;
}

async function postOtlpJson(
  url: string,
  body: Record<string, unknown>,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<void> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch {
    // receiver offline or timed out — never block agy
  } finally {
    clearTimeout(timer);
  }
}

/** Emit one Antigravity hook payload (and transcript token totals, if present)
 *  to hivemon's OTLP/JSON receiver. Never throws; returns the JSON output
 *  object to write to stdout. */
export async function emitAntigravityHook(
  rawInput: string,
  opts: {
    eventName?: string;
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    nowMs?: number;
    fallbackPort?: number;
  } = {}
): Promise<Record<string, unknown>> {
  const env = opts.env ?? process.env;
  let payload: AntigravityHookPayload = {};
  try {
    const parsed: unknown = JSON.parse(rawInput);
    if (parsed && typeof parsed === 'object') payload = parsed as AntigravityHookPayload;
  } catch {
    return antigravityHookOutput(opts.eventName);
  }

  const eventName = payload.hookEventName || opts.eventName;
  const output = antigravityHookOutput(eventName);

  const toggle = (env.ANTIGRAVITY_ENABLE_TELEMETRY ?? '').toLowerCase();
  if (toggle === '0' || toggle === 'false' || toggle === 'off') return output;

  const sessionId = payload.conversationId?.trim();
  if (!sessionId) return output;

  const usage = payload.transcriptPath
    ? await readAntigravityTokens(payload.transcriptPath)
    : { model: null, buckets: [] };

  const nowMs = opts.nowMs ?? Date.now();
  const logsBody = buildAntigravityLogsPayload(payload, { eventName, model: usage.model, nowMs });
  const metricsBody = buildAntigravityMetricsPayload(sessionId, usage, nowMs);
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? ANTIGRAVITY_POST_TIMEOUT_MS;
  const posts: Promise<void>[] = [];

  if (logsBody) posts.push(postOtlpJson(otlpSignalUrl('logs', env, opts.fallbackPort), logsBody, fetchFn, timeoutMs));
  if (metricsBody) posts.push(postOtlpJson(otlpSignalUrl('metrics', env, opts.fallbackPort), metricsBody, fetchFn, timeoutMs));

  await Promise.all(posts);
  return output;
}

// ------------------------------------------------------------ hooks.json management

export const antigravityHooksFile = (home = os.homedir()): string =>
  path.join(home, '.gemini', 'config', 'hooks.json');

/** Shell-safe single-quoted token for hook commands. */
const shQuote = (s: string): string =>
  /^[a-zA-Z0-9_./:-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;

/** Command string written into `~/.gemini/config/hooks.json`. Prefers invoking
 *  the current node binary + built JS entry so hooks still work when a user
 *  bin dir like `~/.local/bin` isn't in `sh -c`'s PATH. */
export function defaultAntigravityHookCommand(
  execPath = process.execPath,
  entry = process.argv[1]
): string {
  if (entry && (entry.endsWith('.js') || entry.endsWith('.mjs'))) {
    return `${shQuote(execPath)} ${shQuote(entry)} hook antigravity`;
  }
  return 'hivemon hook antigravity';
}

/** The `hivemon` hook spec added to `~/.gemini/config/hooks.json`. */
export function antigravityHooksConfig(command = 'hivemon hook antigravity'): Record<string, unknown> {
  const flat = () => [{ type: 'command', command, timeout: ANTIGRAVITY_HOOK_TIMEOUT_S }];
  const grouped = () => [{ matcher: '*', hooks: flat() }];
  return {
    SessionStart: flat(),
    PreInvocation: flat(),
    PreToolUse: grouped(),
    PostToolUse: grouped(),
    PostInvocation: flat(),
    Stop: flat(),
  };
}

export interface HooksInstallResult {
  file: string;
  change: 'added' | 'updated' | 'present' | 'invalid-json';
}

/** Merge the `hivemon` hook entry into `~/.gemini/config/hooks.json`,
 *  preserving every other hook entry. Never overwrites invalid JSON. */
export async function installAntigravityHooks(
  command: string,
  home = os.homedir()
): Promise<HooksInstallResult> {
  const file = antigravityHooksFile(home);
  let doc: Record<string, unknown> = {};
  try {
    const raw = await readFile(file, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { file, change: 'invalid-json' };
    }
    doc = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { file, change: 'invalid-json' };
    }
  }
  const want = antigravityHooksConfig(command);
  const hadEntry = ANTIGRAVITY_HOOK_NAME in doc;
  if (hadEntry && JSON.stringify(doc[ANTIGRAVITY_HOOK_NAME]) === JSON.stringify(want)) {
    return { file, change: 'present' };
  }
  doc[ANTIGRAVITY_HOOK_NAME] = want;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + '\n');
  return { file, change: hadEntry ? 'updated' : 'added' };
}

/** Remove only the `hivemon` entry from `~/.gemini/config/hooks.json`.
 *  Deletes the file if it becomes empty. */
export async function removeAntigravityHooks(
  home = os.homedir()
): Promise<{ file: string; removed: boolean }> {
  const file = antigravityHooksFile(home);
  let doc: Record<string, unknown>;
  try {
    const raw = await readFile(file, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { file, removed: false };
    }
    doc = parsed as Record<string, unknown>;
  } catch {
    return { file, removed: false };
  }
  if (!(ANTIGRAVITY_HOOK_NAME in doc)) return { file, removed: false };
  delete doc[ANTIGRAVITY_HOOK_NAME];
  if (Object.keys(doc).length === 0) {
    await rm(file, { force: true });
  } else {
    await writeFile(file, JSON.stringify(doc, null, 2) + '\n');
  }
  return { file, removed: true };
}
