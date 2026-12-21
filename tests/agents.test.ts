import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLogs, parseMetrics } from '../src/lib/otlp.js';
import {
  DONE_AFTER_MS, IDLE_AFTER_MS, PRUNE_AFTER_MS, STALE_AFTER_MS,
  KIND_SLOT,
  agentsRollup, applyEvents, applyMetrics, fmtCost, fmtTokens, sessionHive, shortId, shortModel, sortSessions, stateLabel, telemetryHint, tickStates,
  type AgentSession,
} from '../src/lib/agents.js';
import { COLOR_THEME, LIGHT_COLOR_THEME, MONO_THEME, slotColor } from '../src/lib/theme.js';

const metricBody = (points: object[], temporality = 1) => ({
  resourceMetrics: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] },
    scopeMetrics: [{
      metrics: [{
        name: 'claude_code.token.usage',
        sum: { aggregationTemporality: temporality, isMonotonic: true, dataPoints: points },
      }],
    }],
  }],
});

const point = (session: string, value: number, type = 'input') => ({
  asInt: String(value),
  attributes: [
    { key: 'session.id', value: { stringValue: session } },
    { key: 'type', value: { stringValue: type } },
    { key: 'model', value: { stringValue: 'claude-opus-4' } },
  ],
});

test('parseMetrics flattens points and merges resource attributes', () => {
  const pts = parseMetrics(metricBody([point('s1', 100)]));
  assert.equal(pts.length, 1);
  assert.equal(pts[0].name, 'claude_code.token.usage');
  assert.equal(pts[0].value, 100);
  assert.equal(pts[0].attrs['session.id'], 's1');
  assert.equal(pts[0].attrs['service.name'], 'claude-code');
  assert.equal(pts[0].cumulative, false);
  assert.deepEqual(parseMetrics({}), []);
  assert.deepEqual(parseMetrics(null), []);
});

test('delta metric points accumulate per session', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 100)])), seen, 1000);
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 50, 'output')])), seen, 2000);
  const s = sessions.get('s1')!;
  assert.equal(s.tokens, 150);
  assert.equal(s.model, 'claude-opus-4');
  assert.equal(s.kind, 'claude');
  assert.equal(s.state, 'working');
});

test('cumulative sums are converted to deltas', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 100)], 2)), seen, 1000);
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 180)], 2)), seen, 2000);
  assert.equal(sessions.get('s1')!.tokens, 180); // 100 + (180-100)
});

test('events drive state: prompt → working, api_error → blocked, new prompt → working', () => {
  const sessions = new Map<string, AgentSession>();
  const ev = (name: string, t: number) => parseLogs({
    resourceLogs: [{
      scopeLogs: [{
        logRecords: [{
          timeUnixNano: String(t * 1e6),
          attributes: [
            { key: 'event.name', value: { stringValue: name } },
            { key: 'session.id', value: { stringValue: 's1' } },
          ],
        }],
      }],
    }],
  });
  applyEvents(sessions, ev('claude_code.user_prompt', 1000));
  assert.equal(sessions.get('s1')!.state, 'working');
  applyEvents(sessions, ev('claude_code.api_error', 2000));
  assert.equal(sessions.get('s1')!.state, 'blocked');
  assert.equal(sessions.get('s1')!.lastEvent, 'api_error');
  applyEvents(sessions, ev('claude_code.api_request', 3000));
  assert.equal(sessions.get('s1')!.state, 'working');
});

test('activity resumes a quiet session: metric deltas and any event count as work', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 10)])), seen, 0);
  tickStates(sessions, IDLE_AFTER_MS + 1);
  assert.equal(sessions.get('s1')!.state, 'idle');
  // a long tool run emits tool_result events but no tokens — stay working
  const toolResult = parseLogs({
    resourceLogs: [{
      scopeLogs: [{
        logRecords: [{
          timeUnixNano: String((IDLE_AFTER_MS + 2) * 1e6),
          attributes: [
            { key: 'event.name', value: { stringValue: 'claude_code.tool_result' } },
            { key: 'session.id', value: { stringValue: 's1' } },
          ],
        }],
      }],
    }],
  });
  applyEvents(sessions, toolResult);
  assert.equal(sessions.get('s1')!.state, 'working');
  tickStates(sessions, 2 * IDLE_AFTER_MS + 3);
  assert.equal(sessions.get('s1')!.state, 'idle');
  // late tokens (API request finished) also wake it up
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 5, 'output')])), seen, 2 * IDLE_AFTER_MS + 4);
  assert.equal(sessions.get('s1')!.state, 'working');
});

test('staleness: working → idle → done → pruned', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 1)])), seen, 0);
  tickStates(sessions, IDLE_AFTER_MS + 1);
  assert.equal(sessions.get('s1')!.state, 'idle');
  tickStates(sessions, DONE_AFTER_MS + 1);
  assert.equal(sessions.get('s1')!.state, 'done');
  tickStates(sessions, PRUNE_AFTER_MS + 1);
  assert.equal(sessions.size, 0);
});

test('sortSessions puts blocked first, then working, then quiet', () => {
  const mk = (id: string, state: AgentSession['state']): AgentSession => ({
    id, kind: 'claude', model: null, state, tokens: 0, cost: 0, cwd: null,
    startedAt: 0, lastActivityAt: 0, lastEvent: null,
  });
  const sessions = new Map([
    ['a', mk('a', 'idle')], ['b', mk('b', 'working')], ['c', mk('c', 'blocked')], ['d', mk('d', 'done')],
  ]);
  assert.deepEqual(sortSessions(sessions).map((s) => s.id), ['c', 'b', 'a', 'd']);
});

test('token and cost formatting', () => {
  assert.equal(fmtTokens(999), '999');
  assert.equal(fmtTokens(1234), '1.2k');
  assert.equal(fmtTokens(2_500_000), '2.5M');
  assert.equal(fmtTokens(-5), '0');
  assert.equal(fmtCost(1.234), '$1.23');
  assert.equal(fmtCost(0), '$0.00');
});

test('shortModel strips brand, provider and dates, compacts versions', () => {
  assert.equal(shortModel('claude-sonnet-4-5-20250929'), 'sonnet-4.5');
  assert.equal(shortModel('claude-sonnet-4-6'), 'sonnet-4.6');
  assert.equal(shortModel('claude-opus-4-1'), 'opus-4.1');
  assert.equal(shortModel('claude-3-5-haiku-20241022'), 'haiku-3.5');
  assert.equal(shortModel('anthropic/claude-opus-4-5-20251101'), 'opus-4.5');
  assert.equal(shortModel('claude-sonnet-4-5@20250929'), 'sonnet-4.5');
  assert.equal(shortModel('claude-opus-4-2025-05-14'), 'opus-4');
  assert.equal(shortModel('claude-sonnet-4-5-latest'), 'sonnet-4.5');
  // non-claude models keep their shape, minus provider/dates
  assert.equal(shortModel('openai/gpt-5.1-codex'), 'gpt-5.1-codex');
  assert.equal(shortModel('gpt-4-1'), 'gpt-4.1');
  assert.equal(shortModel('grok-code'), 'grok-code');
  assert.equal(shortModel(''), '');
});

test('every known agent kind has its own colour slot, distinct in color mode', () => {
  const kinds = ['claude', 'docent', 'opencode', 'antigravity'] as const;
  const dark = kinds.map((k) => slotColor(COLOR_THEME, KIND_SLOT[k]));
  const light = kinds.map((k) => slotColor(LIGHT_COLOR_THEME, KIND_SLOT[k]));
  assert.equal(new Set(dark).size, kinds.length);
  assert.equal(new Set(light).size, kinds.length);
  for (const k of kinds) assert.equal(slotColor(MONO_THEME, KIND_SLOT[k]), 'white'); // mono collapses
});

test('sessionHive: working agents light up in their kind colour, blocked warns, quiet stays hollow', () => {
  const mk = (id: string, kind: AgentSession['kind'], state: AgentSession['state']): AgentSession => ({
    id, kind, model: null, state, tokens: 0, cost: 0, cwd: null,
    startedAt: 0, lastActivityAt: 0, lastEvent: null,
  });
  const sessions = new Map<string, AgentSession>([
    ['a', mk('a', 'claude', 'idle')],
    ['b', mk('b', 'docent', 'working')],
    ['c', mk('c', 'opencode', 'blocked')],
    ['d', mk('d', 'claude', 'done')],
  ]);
  const cells = sessionHive(sessions);
  // ordered like the rows: blocked, working, then quiet
  assert.deepEqual(cells.map((c) => c.state), ['blocked', 'working', 'idle', 'done']);
  assert.equal(cells[0].glyph, '⬢');
  assert.equal(cells[0].slot, 'warn');
  assert.equal(cells[1].glyph, '⬢');
  assert.equal(cells[1].slot, KIND_SLOT.docent);
  assert.equal(cells[2].glyph, '⬡');
  assert.equal(cells[2].slot, 'muted');
  assert.equal(cells[3].glyph, '⬡');
  assert.deepEqual(sessionHive(new Map()), []);
});

const countBody = (name: string, session: string, value: number, temporality = 1) => ({
  resourceMetrics: [{
    scopeMetrics: [{
      metrics: [{
        name,
        sum: {
          aggregationTemporality: temporality, isMonotonic: true,
          dataPoints: [{ asInt: String(value), attributes: [{ key: 'session.id', value: { stringValue: session } }] }],
        },
      }],
    }],
  }],
});

test('commit and PR counters accumulate; cumulative sums become deltas', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(countBody('claude_code.commit.count', 's1', 1)), seen, 1000);
  applyMetrics(sessions, parseMetrics(countBody('claude_code.commit.count', 's1', 2)), seen, 2000);
  applyMetrics(sessions, parseMetrics(countBody('claude_code.pull_request.count', 's1', 5, 2)), seen, 3000);
  applyMetrics(sessions, parseMetrics(countBody('claude_code.pull_request.count', 's1', 7, 2)), seen, 4000);
  const s = sessions.get('s1')!;
  assert.equal(s.commits, 3); // delta points: 1 + 2
  assert.equal(s.prs, 7); // cumulative: 5 baseline + (7-5)
  // sessions without those metrics default to zero
  applyMetrics(sessions, parseMetrics(metricBody([point('s2', 10)])), seen, 5000);
  assert.equal(sessions.get('s2')!.commits, 0);
  assert.equal(sessions.get('s2')!.prs, 0);
});

test('agentsRollup: fleet counts, cost only when non-zero, commits/PRs', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  applyMetrics(sessions, parseMetrics(metricBody([point('s1', 10)])), seen, 1000);
  applyMetrics(sessions, parseMetrics(metricBody([point('s2', 10)])), seen, 1000);
  const a = sessions.get('s1')!;
  const b = sessions.get('s2')!;
  a.state = 'working'; a.commits = 2; a.prs = 1;
  b.state = 'blocked';
  // cost is 0 on both: omitted entirely, no "$0.00" padding
  assert.equal(agentsRollup([a, b]), '2 sessions · 1 blocked · 2 commits · 1 PR');
  a.cost = 1.5; b.cost = 0.37;
  assert.equal(agentsRollup([a, b]), '2 sessions · 1 blocked · $1.87 · 2 commits · 1 PR');
  assert.equal(agentsRollup([b]), '1 session · 1 blocked · $0.37');
  assert.equal(agentsRollup([]), '');
});

test('telemetryHint: configured shell waits for data, otherwise the env snippet', () => {
  const waiting = telemetryHint(4318, true);
  assert.equal(waiting[0], 'no telemetry data yet');
  assert.ok(waiting.some((l) => /waiting for the first agent/.test(l)));
  assert.ok(waiting.some((l) => l.includes('127.0.0.1:4318')));
  const hint = telemetryHint(4444, false);
  assert.match(hint[0], /no telemetry data yet/);
  assert.ok(hint.some((l) => l.includes('CLAUDE_CODE_ENABLE_TELEMETRY=1')));
  assert.ok(hint.some((l) => l.includes('http://127.0.0.1:4444')));
});

test('docent.* metrics and events are counted like claude_code.* ones', () => {
  const sessions = new Map<string, AgentSession>();
  const res = { attributes: [{ key: 'service.name', value: { stringValue: 'docent' } }] };
  const attrs = [{ key: 'session.id', value: { stringValue: 'd1' } }];
  applyMetrics(sessions, parseMetrics({
    resourceMetrics: [{
      resource: res,
      scopeMetrics: [{
        metrics: [
          { name: 'docent.token.usage', sum: { aggregationTemporality: 1, dataPoints: [{ asInt: '120', attributes: attrs }] } },
          { name: 'docent.cost.usage', sum: { aggregationTemporality: 1, dataPoints: [{ asDouble: 0.5, attributes: attrs }] } },
        ],
      }],
    }],
  }), new Map(), 1000);
  const s = sessions.get('d1')!;
  assert.equal(s.kind, 'docent');
  assert.equal(s.tokens, 120);
  assert.equal(s.cost, 0.5);

  const ev = (name: string, t: number) => parseLogs({
    resourceLogs: [{
      resource: res,
      scopeLogs: [{ logRecords: [{ timeUnixNano: String(t * 1e6), attributes: [{ key: 'event.name', value: { stringValue: name } }, ...attrs] }] }],
    }],
  });
  applyEvents(sessions, ev('docent.api_error', 2000));
  assert.equal(s.state, 'blocked');
  assert.equal(s.lastEvent, 'api_error');
  // a bare event name from a docent service gets the docent prefix
  applyEvents(sessions, ev('user_prompt', 3000));
  assert.equal(s.state, 'working');
  assert.equal(s.lastEvent, 'user_prompt');
});

const docentEvent = (name: string, t: number, extra: Record<string, string> = {}) => parseLogs({
  resourceLogs: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'docent' } }] },
    scopeLogs: [{
      logRecords: [{
        timeUnixNano: String(t * 1e6),
        body: { stringValue: `docent.${name}` },
        attributes: Object.entries({ 'event.name': name, 'session.id': 'd1', ...extra })
          .map(([key, v]) => ({ key, value: { stringValue: v } })),
      }],
    }],
  }],
});

test('docent agent_state sets the state and what it is about', () => {
  const sessions = new Map<string, AgentSession>();
  applyEvents(sessions, docentEvent('agent_state', 1000, { state: 'blocked', reason: 'approval', tool_name: 'bash' }));
  const s = sessions.get('d1')!;
  assert.equal(s.state, 'blocked');
  assert.equal(s.detail, 'approval');
  assert.equal(stateLabel(s), 'blocked·approval');
  applyEvents(sessions, docentEvent('agent_state', 2000, { state: 'working', reason: 'tool:bash' }));
  assert.equal(stateLabel(s), 'working·bash');
  // a server step shows by its name, as a tool does
  assert.equal(stateLabel({ state: 'working', detail: 'server:attachments' }), 'working·attachments');
  // error is shown as blocked, since it waits on the user
  applyEvents(sessions, docentEvent('agent_state', 3000, { state: 'error', reason: 'turn_failed' }));
  assert.equal(stateLabel(s), 'blocked·turn_failed');
  // an older report arriving late doesn't win
  applyEvents(sessions, docentEvent('agent_state', 2500, { state: 'working', reason: 'streaming' }));
  assert.equal(stateLabel(s), 'blocked·turn_failed');
});

test('a reported state is not second-guessed by other events or silence', () => {
  const sessions = new Map<string, AgentSession>();
  applyEvents(sessions, docentEvent('agent_state', 1000, { state: 'blocked', reason: 'approval' }));
  const s = sessions.get('d1')!;
  // tool_result would mean working for an agent that doesn't report its state
  applyEvents(sessions, docentEvent('tool_result', 1500));
  assert.equal(s.state, 'blocked');
  assert.equal(s.lastEvent, 'tool_result');
  applyMetrics(sessions, [{ name: 'docent.token.usage', value: 5, cumulative: false, attrs: { 'session.id': 'd1' } }], new Map(), 1600);
  assert.equal(s.state, 'blocked');

  // a long tool run stays working past the 30s idle decay while repeats arrive
  applyEvents(sessions, docentEvent('agent_state', 2000, { state: 'working', reason: 'tool:bash' }));
  applyEvents(sessions, docentEvent('agent_state', 2000 + IDLE_AFTER_MS, { state: 'working', reason: 'tool:bash' }));
  tickStates(sessions, 2000 + IDLE_AFTER_MS + 10_000);
  assert.equal(stateLabel(s), 'working·bash');
});

test('a reported state goes stale when its repeats stop, then ends normally', () => {
  const sessions = new Map<string, AgentSession>();
  applyEvents(sessions, docentEvent('agent_state', 1000, { state: 'working', reason: 'streaming' }));
  const s = sessions.get('d1')!;
  tickStates(sessions, 1000 + STALE_AFTER_MS - 1);
  assert.equal(s.state, 'working');
  tickStates(sessions, 1000 + STALE_AFTER_MS + 1);
  assert.equal(stateLabel(s), 'idle·stale');
  tickStates(sessions, 1000 + DONE_AFTER_MS + 1);
  assert.equal(s.state, 'done');
});

test('docent session_end marks the session done', () => {
  const sessions = new Map<string, AgentSession>();
  applyEvents(sessions, docentEvent('agent_state', 1000, { state: 'idle', reason: 'turn_done' }));
  applyEvents(sessions, docentEvent('session_end', 2000, { reason: 'quit' }));
  const s = sessions.get('d1')!;
  assert.equal(s.state, 'done');
  assert.equal(stateLabel(s), 'done');
  tickStates(sessions, 2000 + STALE_AFTER_MS + 1);
  assert.equal(s.state, 'done');
});

test('names from other agents are still ignored', () => {
  const sessions = new Map<string, AgentSession>();
  applyEvents(sessions, [{ name: 'other_tool.user_prompt', timeMs: 1, attrs: { 'session.id': 'x' } }]);
  assert.equal(sessions.size, 0);
});

test('antigravity.* metrics and events follow the same pattern as claude and docent', () => {
  const sessions = new Map<string, AgentSession>();
  const seen = new Map<string, number>();
  const res = { attributes: [{ key: 'service.name', value: { stringValue: 'antigravity' } }] };
  const attrs = [{ key: 'session.id', value: { stringValue: '13b4f8f9-da7f-45db-be01-afa5c38449d5' } }];
  applyMetrics(sessions, parseMetrics({
    resourceMetrics: [{
      resource: res,
      scopeMetrics: [{
        metrics: [
          {
            name: 'antigravity.token.usage',
            sum: { aggregationTemporality: 2, dataPoints: [{ asInt: '420', attributes: [...attrs, { key: 'model', value: { stringValue: 'gemini-helium-high' } }] }] },
          },
        ],
      }],
    }],
  }), seen, 1000);
  const s = sessions.get('13b4f8f9-da7f-45db-be01-afa5c38449d5')!;
  assert.equal(s.kind, 'antigravity');
  assert.equal(s.tokens, 420);
  assert.equal(s.model, 'gemini-helium-high');

  const ev = (name: string, t: number, extra: Record<string, string> = {}) => parseLogs({
    resourceLogs: [{
      resource: res,
      scopeLogs: [{
        logRecords: [{
          timeUnixNano: String(t * 1e6),
          attributes: [
            { key: 'event.name', value: { stringValue: name } },
            ...attrs,
            ...Object.entries(extra).map(([key, v]) => ({ key, value: { stringValue: v } })),
          ],
        }],
      }],
    }],
  });
  applyEvents(sessions, ev('agent_state', 2000, { state: 'working', reason: 'tool:run_command' }));
  assert.equal(stateLabel(s), 'working·run_command');
  applyEvents(sessions, ev('agent_state', 3000, { state: 'error', reason: 'turn_failed' }));
  assert.equal(stateLabel(s), 'blocked·turn_failed');
});

test('shortId keeps the part of the id that tells sessions apart', () => {
  // claude: a UUID, random from its first character
  assert.equal(shortId('3f2a9c1e-77b0-4d2e-9a61-0c5e8d4b2f10'), '3f2a9c1e');
  // docent: `cli-<nanos>-<pid>` — every id starts `cli-1796` for days, so two
  // docents read the same; show the pid tail instead
  assert.equal(shortId('cli-1796421837523119000-34134'), '…34134');
  assert.notEqual(shortId('cli-1796421837523119000-34134'), shortId('cli-1796422001020304000-51277'));
  // pid rows keep the whole pid (was `pid:4424` for pid 44243)
  assert.equal(shortId('pid:44243'), 'p:44243');
  assert.equal(shortId('pid:123'), 'p:123');
  assert.equal(shortId('pid:4194304'), '4194304');
  // short ids and the `unknown` fallback pass through; all fit the column
  assert.equal(shortId('unknown'), 'unknown');
  assert.equal(shortId('some-opaque-session-identifier'), '…ntifier');
  for (const id of ['cli-1796421837523119000-34134', 'pid:4194304', 'pid:44243', 'x'.repeat(40)]) {
    assert.ok(shortId(id).length <= 8, id);
  }
});
