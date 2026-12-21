import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  antigravityHookOutput,
  antigravityHooksConfig,
  antigravityHooksFile,
  buildAntigravityLogsPayload,
  buildAntigravityMetricsPayload,
  defaultAntigravityHookCommand,
  emitAntigravityHook,
  installAntigravityHooks,
  otlpSignalUrl,
  parseAntigravityTokens,
  removeAntigravityHooks,
} from '../src/lib/antigravity.js';
import { parseLogs, parseMetrics } from '../src/lib/otlp.js';
import { applyEvents, applyMetrics, stateLabel, type AgentSession } from '../src/lib/agents.js';

const tmpHome = () => mkdtemp(path.join(os.tmpdir(), 'hivemon-agy-'));
const exists = (f: string) => access(f).then(() => true, () => false);

test('parseAntigravityTokens sums tokens per model/type and deduplicates by step_index', () => {
  const transcript = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-helium-high', input_tokens: 100, cache_read_tokens: 20, output_tokens: 10 }),
    // duplicate step_index: last line wins
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-helium-high', input_tokens: 120, cache_read_tokens: 30, output_tokens: 15 }),
    JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'tool out' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-carbon-low', input_tokens: 50, cache_read_tokens: 0, output_tokens: 25 }),
    'not-json',
  ].join('\n');

  const usage = parseAntigravityTokens(transcript);
  assert.equal(usage.model, 'gemini-carbon-low');
  const byKey = new Map(usage.buckets.map((b) => [`${b.model}:${b.type}`, b.tokens]));
  assert.equal(byKey.get('gemini-helium-high:input'), 120);
  assert.equal(byKey.get('gemini-helium-high:cacheRead'), 30);
  assert.equal(byKey.get('gemini-helium-high:output'), 15);
  assert.equal(byKey.get('gemini-carbon-low:input'), 50);
  assert.equal(byKey.get('gemini-carbon-low:output'), 25);
  assert.equal(byKey.has('gemini-carbon-low:cacheRead'), false);
});

test('hook payloads map to antigravity.* OTLP logs and fold cleanly into agents.ts', () => {
  const sessions = new Map<string, AgentSession>();
  const cid = '13b4f8f9-da7f-45db-be01-afa5c38449d5';

  const apply = (payload: Record<string, unknown>, nowMs: number, model?: string) => {
    const body = buildAntigravityLogsPayload({ conversationId: cid, cwd: '/repo', ...payload }, { nowMs, model });
    assert.ok(body);
    applyEvents(sessions, parseLogs(body, nowMs));
    return sessions.get(cid)!;
  };

  let s = apply({ hookEventName: 'SessionStart', modelName: 'auto' }, 1000, 'gemini-helium-high');
  assert.equal(s.kind, 'antigravity');
  assert.equal(s.model, 'gemini-helium-high');
  assert.equal(stateLabel(s), 'idle·ready');

  s = apply({ hookEventName: 'PreInvocation', invocationNum: 0 }, 2000);
  assert.equal(stateLabel(s), 'working·thinking');

  s = apply({ hookEventName: 'PreToolUse', toolCall: { name: 'run_command' } }, 3000);
  assert.equal(stateLabel(s), 'working·run_command');

  s = apply({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command' }, error: 'exit status 1' }, 4000);
  assert.equal(stateLabel(s), 'working·thinking');

  s = apply({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }, 5000);
  assert.equal(stateLabel(s), 'idle·turn_done');

  s = apply({ hookEventName: 'Stop', terminationReason: 'ERROR' }, 6000);
  assert.equal(stateLabel(s), 'blocked·turn_failed');

  s = apply({ hookEventName: 'Stop', terminationReason: 'MAX_TOKEN_BUDGET_EXCEEDED' }, 7000);
  assert.equal(stateLabel(s), 'blocked·max_token_budget_exceeded');
});

test('cumulative antigravity.token.usage metrics do not double count across hook calls', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  const cid = 'abc12345-0000-0000-0000-000000000000';

  const u1 = parseAntigravityTokens(JSON.stringify({ step_index: 1, model: 'gemini-helium-high', input_tokens: 100, output_tokens: 20 }));
  const u2 = parseAntigravityTokens([
    JSON.stringify({ step_index: 1, model: 'gemini-helium-high', input_tokens: 100, output_tokens: 20 }),
    JSON.stringify({ step_index: 2, model: 'gemini-helium-high', input_tokens: 200, output_tokens: 30, cache_read_tokens: 50 }),
  ].join('\n'));

  applyMetrics(sessions, parseMetrics(buildAntigravityMetricsPayload(cid, u1, 1000)), seen, 1000);
  assert.equal(sessions.get(cid)!.tokens, 120);
  // re-sending the exact same cumulative total adds zero
  applyMetrics(sessions, parseMetrics(buildAntigravityMetricsPayload(cid, u1, 1500)), seen, 1500);
  assert.equal(sessions.get(cid)!.tokens, 120);
  // advancing the transcript adds only the delta
  applyMetrics(sessions, parseMetrics(buildAntigravityMetricsPayload(cid, u2, 2000)), seen, 2000);
  assert.equal(sessions.get(cid)!.tokens, 400);
  assert.equal(sessions.get(cid)!.kind, 'antigravity');
});

test('antigravityHookOutput never auto-allows PreToolUse and returns valid Stop decision', () => {
  assert.deepEqual(antigravityHookOutput('PreToolUse'), {});
  assert.deepEqual(antigravityHookOutput('PostToolUse'), {});
  assert.deepEqual(antigravityHookOutput('PreInvocation'), {});
  assert.deepEqual(antigravityHookOutput('Stop'), { decision: 'stop' });
});

test('otlpSignalUrl honors per-signal overrides and fallback port', () => {
  assert.equal(otlpSignalUrl('logs', {}, 5555), 'http://127.0.0.1:5555/v1/logs');
  assert.equal(otlpSignalUrl('metrics', { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4400/' }), 'http://localhost:4400/v1/metrics');
  assert.equal(otlpSignalUrl('logs', { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:9999/v1/logs' }), 'http://127.0.0.1:9999/v1/logs');
});

test('emitAntigravityHook posts logs and transcript metrics, and respects opt-out and errors', async () => {
  const home = await tmpHome();
  const transcript = path.join(home, 'transcript.jsonl');
  await writeFile(transcript, JSON.stringify({ step_index: 1, model: 'gemini-helium-high', input_tokens: 77, output_tokens: 23 }) + '\n');

  const calls: Array<{ url: string; body: string }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  const input = JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: '11112222-3333-4444-5555-666677778888',
    transcriptPath: transcript,
    modelName: 'auto',
    toolCall: { name: 'read_file' },
  });

  const out = await emitAntigravityHook(input, { env: {}, fetchFn: fakeFetch, fallbackPort: 4399, nowMs: 10_000 });
  assert.deepEqual(out, {});
  assert.deepEqual(calls.map((c) => c.url).sort(), [
    'http://127.0.0.1:4399/v1/logs',
    'http://127.0.0.1:4399/v1/metrics',
  ]);
  assert.ok(calls.find((c) => c.url.endsWith('/v1/logs'))!.body.includes('tool:read_file'));
  assert.ok(calls.find((c) => c.url.endsWith('/v1/metrics'))!.body.includes('antigravity.token.usage'));

  // explicit opt-out sends nothing
  calls.length = 0;
  await emitAntigravityHook(input, { env: { ANTIGRAVITY_ENABLE_TELEMETRY: '0' }, fetchFn: fakeFetch });
  assert.equal(calls.length, 0);

  // network failure and malformed JSON never throw
  const failingFetch = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
  assert.deepEqual(await emitAntigravityHook(input, { env: {}, fetchFn: failingFetch }), {});
  assert.deepEqual(await emitAntigravityHook('{bad', { eventName: 'Stop', env: {}, fetchFn: failingFetch }), { decision: 'stop' });
});

test('installAntigravityHooks and removeAntigravityHooks preserve other hooks and reject invalid JSON', async () => {
  const home = await tmpHome();
  const file = antigravityHooksFile(home);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ 'my-lint': { Stop: [] } }, null, 2));

  const cmd = defaultAntigravityHookCommand('/usr/bin/node', '/opt/hivemon/dist/index.js');
  assert.equal(cmd, '/usr/bin/node /opt/hivemon/dist/index.js hook antigravity');
  assert.equal(defaultAntigravityHookCommand('/usr/bin/node', '/repo/src/index.tsx'), 'hivemon hook antigravity');

  const r1 = await installAntigravityHooks(cmd, home);
  assert.equal(r1.change, 'added');
  const installed = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(installed['my-lint'], { Stop: [] });
  assert.deepEqual(installed.hivemon, antigravityHooksConfig(cmd));

  assert.equal((await installAntigravityHooks(cmd, home)).change, 'present');
  assert.equal((await installAntigravityHooks('hivemon hook antigravity', home)).change, 'updated');

  assert.deepEqual(await removeAntigravityHooks(home), { file, removed: true });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { 'my-lint': { Stop: [] } });
  assert.equal(await exists(file), true);

  // invalid JSON is left untouched
  await writeFile(file, '{not valid json');
  assert.equal((await installAntigravityHooks(cmd, home)).change, 'invalid-json');
  assert.equal(await readFile(file, 'utf8'), '{not valid json');
});
