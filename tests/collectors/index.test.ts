import test from 'node:test';
import assert from 'node:assert/strict';
import { KNOWN_AGENTS } from '../../src/lib/known-agents.js';
import { COLLECTORS } from '../../src/lib/collectors/index.js';

test('every AgentKind has a COLLECTORS entry; claude, opencode and copilot read local state', () => {
  for (const kind of Object.keys(KNOWN_AGENTS)) {
    assert.ok(kind in COLLECTORS, `COLLECTORS is missing ${kind}`);
  }
  assert.equal(Object.keys(COLLECTORS).length, Object.keys(KNOWN_AGENTS).length);
  assert.notEqual(COLLECTORS.claude, null);
  assert.notEqual(COLLECTORS.opencode, null);
  assert.notEqual(COLLECTORS.copilot, null);
});
