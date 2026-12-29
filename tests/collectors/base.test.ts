import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { hasChildStartedAfter, processStartMs } from '../../src/lib/collectors/base.js';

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

test('hasChildStartedAfter: a pid with no children returns false', async () => {
  // 2^31-1 is beyond any real pid: nothing has it as ppid
  assert.equal(await hasChildStartedAfter(2_147_483_647, Date.now() - 60_000), false);
});

test('hasChildStartedAfter: a live child started after the cutoff is detected', async () => {
  // generous window so even a child spawned just before the call qualifies
  const sinceMs = Date.now() - 60_000;
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
    stdio: 'ignore',
  });
  try {
    // give ps a moment to see the spawned child
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await hasChildStartedAfter(process.pid, sinceMs), true);
  } finally {
    child.kill();
  }
});

test('hasChildStartedAfter: a future cutoff ignores even a live child', async () => {
  // spawn a child that has clearly started in the past, but ask for children
  // started an hour from now — the live child must not match.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await hasChildStartedAfter(process.pid, Date.now() + 60 * 60_000), false);
  } finally {
    child.kill();
  }
});
