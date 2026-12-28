import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { processCwd, processStartMs } from '../../src/lib/collectors/base.js';
import { BLOCKED_GRACE_MS, codexCollector } from '../../src/lib/collectors/codex.js';

test('codexCollector: a pending escalation shows working until it has waited BLOCKED_GRACE_MS', async (t) => {
  // this test process stands in for codex: its own cwd and start time
  const cwd = await processCwd(process.pid);
  const start = await processStartMs(process.pid);
  assert.ok(cwd);
  assert.ok(start !== null);
  const home = await mkdtemp(path.join(os.tmpdir(), 'hivemon-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(() => codexCollector.forget(process.pid));
  const day = path.join(home, 'sessions', '2026', '12', '21');
  await mkdir(day, { recursive: true });
  const ts = (ms: number): string => new Date(ms).toISOString();
  const asked = start + 2_000;
  const lines = [
    { timestamp: ts(start + 1_000), type: 'session_meta', payload: { session_id: 'grace', cwd, timestamp: ts(start + 1_000) } },
    { timestamp: ts(start + 1_000), type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: ts(start + 1_000), type: 'turn_context', payload: { model: 'gpt-test', approvals_reviewer: 'user' } },
    {
      timestamp: ts(asked),
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        name: 'exec',
        call_id: 'call_1',
        input: 'const r = await tools.exec_command({cmd:"npm test",sandbox_permissions:"require_escalated",justification:"May I?"});',
      },
    },
  ];
  await writeFile(path.join(day, 'rollout-2026-12-21T10-00-00-grace.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const ctx = { pid: process.pid, command: 'codex', env: { CODEX_HOME: home }, now: asked + BLOCKED_GRACE_MS - 1_000 };
  // the ask is only a guess, so a quick answer shouldn't ring the bell
  const early = await codexCollector.snapshot(ctx);
  assert.equal(early?.state, 'working');
  assert.equal(early?.lastEvent, 'turn');
  // still waiting with the file unchanged: now it counts
  const late = await codexCollector.snapshot({ ...ctx, now: asked + BLOCKED_GRACE_MS + 1_000 });
  assert.equal(late?.state, 'blocked');
  assert.equal(late?.lastEvent, 'approval:exec');
});
