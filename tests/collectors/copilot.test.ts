import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copilotCollector, findCopilotSession, parseCopilotEvents } from '../../src/lib/collectors/copilot.js';

const HOME = fileURLToPath(new URL('../fixtures/copilot', import.meta.url));

test('findCopilotSession: the pid lock names its session folder; unknown pids are null', async () => {
  const dir = await findCopilotSession(4242, HOME);
  assert.equal(dir, path.join(HOME, 'session-state', '11111111-2222-4333-8444-555555555555'));
  assert.equal(await findCopilotSession(1, HOME), null);
});

test('parseCopilotEvents: fixture states — full idle, mid-permission blocked, open turn working', async () => {
  const dir = path.join(HOME, 'session-state', '11111111-2222-4333-8444-555555555555');
  const text = await readFile(path.join(dir, 'events.jsonl'), 'utf8');
  const lines = text.split('\n').filter((l) => l.trim());
  const now = Date.parse('2026-12-17T22:35:00Z');

  const full = parseCopilotEvents(text, now);
  assert.equal(full?.state, 'idle');
  assert.equal(full?.lastEvent, null);
  assert.equal(full?.model, 'mai-code-2-flash');
  // 19309+29+1536 + 19377+15+18944 + 19525+31+18944
  assert.equal(full?.tokens, 97710);

  const blocked = parseCopilotEvents(lines.slice(0, 20).join('\n'), now);
  assert.equal(blocked?.state, 'blocked');
  assert.equal(blocked?.lastEvent, 'approval:write');
  assert.equal(blocked?.model, 'mai-code-2-flash');

  const working = parseCopilotEvents(lines.slice(0, 16).join('\n'), now);
  assert.equal(working?.state, 'working');
  assert.equal(working?.model, 'mai-code-2-flash');

  assert.equal(parseCopilotEvents('', now), null);
});

test('copilotCollector: snapshots the fixture session via COPILOT_HOME; unknown pid is null', async () => {
  const ctx = { pid: 4242, command: 'copilot', env: { COPILOT_HOME: HOME }, now: Date.now() };
  const snap = await copilotCollector.snapshot(ctx);
  assert.equal(snap?.state, 'idle');
  assert.equal(snap?.model, 'mai-code-2-flash');
  assert.equal(snap?.tokens, 97710);
  // second scan hits the caches and agrees
  assert.deepEqual(await copilotCollector.snapshot(ctx), snap);
  assert.equal(await copilotCollector.snapshot({ ...ctx, pid: 1 }), null);
  copilotCollector.forget(4242);
  assert.deepEqual(await copilotCollector.snapshot(ctx), snap);
});
