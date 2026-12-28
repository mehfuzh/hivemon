import test from 'node:test';
import assert from 'node:assert/strict';
import { processStartMs } from '../../src/lib/collectors/base.js';

test('processStartMs: this process started in the past, and the answer is stable', async () => {
  const start = await processStartMs(process.pid);
  assert.ok(start !== null, 'expected a start time for our own pid');
  assert.ok(start <= Date.now(), 'start is not in the future');
  assert.ok(Date.now() - start < 60 * 60_000, 'the test process started within the hour');
  // ps gives whole seconds — repeated calls agree exactly
  assert.equal(await processStartMs(process.pid), start);
});

test('processStartMs: a pid with no process returns null', async () => {
  // 2^31-1 is beyond any real pid: ps exits non-zero
  assert.equal(await processStartMs(2_147_483_647), null);
});
