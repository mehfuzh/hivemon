import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCollector, fetchClaudeSnapshot, findTranscript, mungedDirs, parseTranscript, readClaudeSession, type TranscriptCacheEntry } from '../../src/lib/collectors/claude.js';
import { applySnapshot, type AgentSession } from '../../src/lib/agents.js';

const FIXTURE_HOME = fileURLToPath(new URL('../fixtures/claude', import.meta.url));

test('readClaudeSession: waiting session reports its prompt, idle has null, unknown pid is null', async () => {
  const waiting = await readClaudeSession(4242, FIXTURE_HOME);
  assert.deepEqual(waiting, {
    sessionId: '11111111-aaaa-4bbb-8ccc-000000004242',
    cwd: '/work/demo',
    status: 'waiting',
    waitingFor: 'permission prompt',
  });
  const idle = await readClaudeSession(4244, FIXTURE_HOME);
  assert.equal(idle?.status, 'idle');
  assert.equal(idle?.waitingFor, null);
  assert.equal(await readClaudeSession(9999, FIXTURE_HOME), null);
});

const NOW = Date.parse('2026-12-04T12:00:00Z');
const at = (secAgo: number) => new Date(NOW - secAgo * 1000).toISOString();
const line = (o: unknown) => JSON.stringify(o);

test('parseTranscript: mid-turn assistant entry is working, tokens sum incl. cache', () => {
  const text = [
    line({ type: 'user', timestamp: at(20), message: { role: 'user', content: 'fix it' } }),
    line({
      type: 'assistant', timestamp: at(5),
      message: {
        model: 'claude-sonnet-4-6', stop_reason: 'tool_use',
        usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 9000, cache_creation_input_tokens: 200 },
      },
    }),
  ].join('\n');
  const snap = parseTranscript(text, NOW)!;
  assert.equal(snap.state, 'working');
  assert.equal(snap.tokens, 9350);
  assert.equal(snap.model, 'claude-sonnet-4-6');
  assert.equal(snap.lastEvent, 'tool_use');
});

test('parseTranscript: ended turn is idle even when recent; stale mid-turn goes idle', () => {
  const ended = line({
    type: 'assistant', timestamp: at(2),
    message: { model: 'm', stop_reason: 'end_turn', usage: { output_tokens: 10 } },
  });
  assert.equal(parseTranscript(ended, NOW)!.state, 'idle');
  const stale = line({
    type: 'assistant', timestamp: at(120),
    message: { model: 'm', stop_reason: null, usage: {} },
  });
  assert.equal(parseTranscript(stale, NOW)!.state, 'idle');
});

test('parseTranscript: user prompt and tool results are working; costUSD summed when present', () => {
  const prompt = line({ type: 'user', timestamp: at(1), message: { content: 'go' } });
  assert.equal(parseTranscript(prompt, NOW)!.state, 'working');
  const toolResult = line({
    type: 'user', timestamp: at(1),
    message: { content: [{ type: 'tool_result', content: 'ok' }] },
  });
  assert.equal(parseTranscript(toolResult, NOW)!.lastEvent, 'tool_result');
  const withCost = [
    line({ type: 'assistant', timestamp: at(3), costUSD: 0.02, message: { stop_reason: 'tool_use', usage: {} } }),
    line({ type: 'assistant', timestamp: at(1), costUSD: 0.03, message: { stop_reason: 'tool_use', usage: {} } }),
  ].join('\n');
  assert.equal(parseTranscript(withCost, NOW)!.cost, 0.05);
});

test('parseTranscript: metadata-only or garbage files return null', () => {
  assert.equal(parseTranscript('', NOW), null);
  assert.equal(parseTranscript('not json\n{broken', NOW), null);
  assert.equal(parseTranscript(line({ type: 'summary', summary: 'x' }), NOW), null);
});

test('mungedDirs covers slash-only and full non-alphanumeric munging', () => {
  assert.deepEqual(mungedDirs('/Users/me/app'), ['-Users-me-app']);
  assert.deepEqual(mungedDirs('/Users/me/my.app'), ['-Users-me-my.app', '-Users-me-my-app']);
});

test('findTranscript picks the newest jsonl in the cwd project dir', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atop-claude-'));
  try {
    const proj = path.join(dir, '-Users-me-app');
    await mkdir(proj);
    const old = path.join(proj, 'old.jsonl');
    const fresh = path.join(proj, 'fresh.jsonl');
    await writeFile(old, '{}');
    await writeFile(fresh, '{}');
    await writeFile(path.join(proj, 'notes.txt'), 'skip me');
    await utimes(old, new Date(NOW - 60_000), new Date(NOW - 60_000));
    await utimes(fresh, new Date(NOW), new Date(NOW));
    assert.equal(await findTranscript('/Users/me/app', dir), fresh);
    assert.equal(await findTranscript('/Users/me/elsewhere', dir), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('fetchClaudeSnapshot: the session file picks its own transcript even when another is newer', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atop-claude-own-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const proj = path.join(dir, 'projects', mungedDirs(process.cwd())[0]);
    await mkdir(proj, { recursive: true });
    const entry = (tokens: number, secAgo: number) =>
      line({
        type: 'assistant', timestamp: new Date(Date.now() - secAgo * 1000).toISOString(),
        message: { model: 'm', stop_reason: 'tool_use', usage: { output_tokens: tokens } },
      });
    const mine = path.join(proj, 'mine.jsonl');
    const other = path.join(proj, 'other.jsonl');
    await writeFile(mine, entry(11, 2));
    await writeFile(other, entry(22, 1));
    await utimes(mine, new Date(NOW - 60_000), new Date(NOW - 60_000)); // the other one is newer
    const sessionsDir = path.join(dir, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(
      path.join(sessionsDir, `${process.pid}.json`),
      JSON.stringify({ sessionId: 'mine', cwd: process.cwd(), status: 'busy' })
    );
    const snap = await fetchClaudeSnapshot(process.pid, new Map<number, TranscriptCacheEntry>());
    assert.equal(snap?.key, 'claude:mine');
    assert.equal(snap?.tokens, 11);
    // without the session file the newest transcript wins again
    await rm(path.join(sessionsDir, `${process.pid}.json`));
    const guess = await fetchClaudeSnapshot(process.pid, new Map<number, TranscriptCacheEntry>());
    assert.equal(guess?.key, 'claude:other');
    assert.equal(guess?.tokens, 22);
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('fetchClaudeSnapshot: claude\'s waiting/idle/busy status overrides the transcript state', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atop-claude-blocked-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const sessionId = '11111111-aaaa-4bbb-8ccc-000000004242';
    const proj = path.join(dir, 'projects', mungedDirs('/work/demo')[0]);
    await mkdir(proj, { recursive: true });
    await writeFile(path.join(proj, `${sessionId}.jsonl`), line({
      type: 'assistant', timestamp: new Date(Date.now() - 2000).toISOString(),
      message: { model: 'm', stop_reason: 'tool_use', usage: { output_tokens: 7 } },
    }));
    const sessionsDir = path.join(dir, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    const sessionFile = path.join(sessionsDir, `${process.pid}.json`);
    const cache = new Map<number, TranscriptCacheEntry>();
    // fixture 4242: status waiting, waitingFor "permission prompt"
    await writeFile(sessionFile, await readFile(path.join(FIXTURE_HOME, 'sessions', '4242.json'), 'utf8'));
    const waiting = await fetchClaudeSnapshot(process.pid, cache);
    assert.equal(waiting?.state, 'blocked');
    assert.equal(waiting?.lastEvent, 'approval');
    // the override never lands in the transcript cache
    assert.equal(cache.get(process.pid)?.snapshot.state, 'working');
    // fixture 4244: status idle — idle even though the transcript's last
    // line is recent mid-turn work
    const idleInfo = JSON.parse(await readFile(path.join(FIXTURE_HOME, 'sessions', '4244.json'), 'utf8'));
    idleInfo.sessionId = sessionId;
    await writeFile(sessionFile, JSON.stringify(idleInfo));
    const idle = await fetchClaudeSnapshot(process.pid, cache);
    assert.equal(idle?.state, 'idle');
    assert.equal(idle?.lastEvent, null);
    // ...and still idle when the transcript's last line is a fresh user prompt
    const transcript = path.join(proj, `${sessionId}.jsonl`);
    await writeFile(transcript, [
      line({
        type: 'assistant', timestamp: new Date(Date.now() - 2000).toISOString(),
        message: { model: 'm', stop_reason: 'tool_use', usage: { output_tokens: 7 } },
      }),
      line({ type: 'user', timestamp: new Date().toISOString(), message: { content: 'go on' } }),
    ].join('\n'));
    const idlePrompt = await fetchClaudeSnapshot(process.pid, cache);
    assert.equal(idlePrompt?.state, 'idle');
    assert.equal(idlePrompt?.lastEvent, null);
    // fixture 4243: status busy — working, keeping the transcript's lastEvent
    const busyInfo = JSON.parse(await readFile(path.join(FIXTURE_HOME, 'sessions', '4243.json'), 'utf8'));
    busyInfo.sessionId = sessionId;
    await writeFile(sessionFile, JSON.stringify(busyInfo));
    const busy = await fetchClaudeSnapshot(process.pid, cache);
    assert.equal(busy?.state, 'working');
    assert.equal(busy?.lastEvent, 'user_prompt');
    // an ended turn has no lastEvent — busy supplies its own
    await writeFile(transcript, line({
      type: 'assistant', timestamp: new Date().toISOString(),
      message: { model: 'm', stop_reason: 'end_turn', usage: { output_tokens: 9 } },
    }));
    const busyEnded = await fetchClaudeSnapshot(process.pid, cache);
    assert.equal(busyEnded?.state, 'working');
    assert.equal(busyEnded?.lastEvent, 'busy');
    // none of the overrides landed in the transcript cache
    assert.equal(cache.get(process.pid)?.snapshot.state, 'idle');
    assert.equal(cache.get(process.pid)?.snapshot.lastEvent, null);
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('claudeCollector: sessionId is the transcript file name, the same id the usage key uses', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atop-claude-coll-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    // the test process's own cwd, so processCwd(process.pid) finds this transcript
    const proj = path.join(dir, 'projects', mungedDirs(process.cwd())[0]);
    await mkdir(proj, { recursive: true });
    const id = 'aaaa1111-2222-4333-8444-555555555555';
    await writeFile(
      path.join(proj, `${id}.jsonl`),
      line({ type: 'user', timestamp: new Date().toISOString(), message: { content: 'go' } })
    );
    const snap = await claudeCollector.snapshot({ pid: process.pid, command: 'claude', env: process.env, now: Date.now() });
    assert.equal(snap?.sessionId, id);
    assert.equal(snap?.usage?.key, `claude:${id}`);
  } finally {
    claudeCollector.forget(process.pid);
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('applySnapshot updates only the pid row; undefined fields, detail and stateAt are left alone', () => {
  const row = (kind: AgentSession['kind']): AgentSession => ({
    id: 'pid:7', kind, model: null, state: 'idle', tokens: 0, cost: 0,
    cwd: null, startedAt: 1, lastActivityAt: 1, lastEvent: null,
  });
  const sessions = new Map<string, AgentSession>();
  sessions.set('pid:7', row('claude'));
  applySnapshot(sessions, 7, {
    state: 'working', lastEvent: 'tool_use', model: 'claude-sonnet-4-6',
    tokens: 9350, cost: 0.05, usage: { key: 'claude:s1', buckets: [] },
    sessionId: 's1',
  }, NOW);
  const s = sessions.get('pid:7')!;
  assert.equal(s.state, 'working');
  assert.equal(s.tokens, 9350);
  assert.equal(s.cost, 0.05);
  assert.equal(s.model, 'claude-sonnet-4-6');
  assert.equal(s.usage?.key, 'claude:s1');
  assert.equal(s.sessionId, 's1');
  // an empty model and undefined fields keep what the row already has;
  // detail and stateAt (the agent's own report) are never touched
  s.detail = 'approval';
  s.stateAt = 5;
  applySnapshot(sessions, 7, { state: 'idle', lastEvent: null, model: null }, NOW + 1);
  assert.equal(s.state, 'idle');
  assert.equal(s.model, 'claude-sonnet-4-6');
  assert.equal(s.tokens, 9350);
  assert.equal(s.sessionId, 's1');
  assert.equal(s.detail, 'approval');
  assert.equal(s.stateAt, 5);
  // missing pids are no-ops
  applySnapshot(sessions, 99, { state: 'working', lastEvent: null }, NOW);
  assert.equal(sessions.size, 1);
});

test('claudeCollector.forget on an unknown pid does not throw', () => {
  assert.doesNotThrow(() => claudeCollector.forget(999_999));
});
