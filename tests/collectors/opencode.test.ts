import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  fetchOpencodeStatus, opencodeCollector, opencodePort, stateFromStatus,
} from '../../src/lib/collectors/opencode.js';
import { applySnapshot, type AgentSession } from '../../src/lib/agents.js';

test('opencodePort: --port flag (space or =), env override wins, no guess without one', () => {
  assert.equal(opencodePort('opencode', {}), null);
  assert.equal(opencodePort('opencode serve', {}), null);
  assert.equal(opencodePort('opencode --port 0', {}), null);
  assert.equal(opencodePort('opencode --port 5000', {}), 5000);
  assert.equal(opencodePort('opencode --port=5001 --hostname 127.0.0.1', {}), 5001);
  assert.equal(opencodePort('opencode --port 5000', { QTOP_OPENCODE_PORT: '6000' }), 6000);
  assert.equal(opencodePort('opencode', { HIVEMON_OPENCODE_PORT: '6001' }), 6001);
  assert.equal(opencodePort('opencode', { QTOP_OPENCODE_PORT: 'junk' }), null);
});

test('opencodeCollector: a process with no known port is never polled', async () => {
  const snap = await opencodeCollector.snapshot({ pid: 1, command: 'opencode ', env: {}, now: Date.now() });
  assert.equal(snap, null);
});

test('stateFromStatus: busy wins, retry → blocked, all idle → idle', () => {
  assert.deepEqual(
    stateFromStatus({ a: { type: 'idle' }, b: { type: 'busy' } }),
    { state: 'working', event: 'busy' }
  );
  assert.deepEqual(
    stateFromStatus({ a: { type: 'retry' }, b: { type: 'idle' } }),
    { state: 'blocked', event: 'retry' }
  );
  assert.deepEqual(stateFromStatus({ a: { type: 'idle' } }), { state: 'idle', event: null });
});

test('stateFromStatus: empty map is idle, non-status payloads are null', () => {
  assert.deepEqual(stateFromStatus({}), { state: 'idle', event: null });
  assert.equal(stateFromStatus(null), null);
  assert.equal(stateFromStatus('busy'), null);
  assert.equal(stateFromStatus({ error: 'unauthorized' }), null);
});

const row = (kind: AgentSession['kind']): AgentSession => ({
  id: 'pid:7', kind, model: null, state: 'idle', tokens: 0, cost: 0,
  cwd: null, startedAt: 1, lastActivityAt: 1, lastEvent: null,
});

test('applySnapshot updates only the pid row, whatever its kind', () => {
  const sessions = new Map<string, AgentSession>();
  sessions.set('pid:7', row('opencode'));
  applySnapshot(sessions, 7, { state: 'working', lastEvent: 'busy' }, 2000);
  assert.equal(sessions.get('pid:7')!.state, 'working');
  assert.equal(sessions.get('pid:7')!.lastEvent, 'busy');
  assert.equal(sessions.get('pid:7')!.lastActivityAt, 2000);
  // no kind check: the scan only calls a process's own kind's collector
  sessions.set('pid:7', row('claude'));
  applySnapshot(sessions, 7, { state: 'blocked', lastEvent: 'retry' }, 3000);
  assert.equal(sessions.get('pid:7')!.state, 'blocked');
  // missing pids are no-ops
  applySnapshot(sessions, 99, { state: 'working', lastEvent: 'busy' }, 3000);
  assert.equal(sessions.size, 1);
});

const serve = (handler: http.RequestListener) =>
  new Promise<{ port: number; close: () => void }>((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      resolve({ port, close: () => srv.close() });
    });
  });

test('fetchOpencodeStatus reads /session/status busy map', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/session/status') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ses_1: { type: 'busy' } }));
    } else { res.statusCode = 404; res.end(); }
  });
  try {
    assert.deepEqual(await fetchOpencodeStatus(s.port), { state: 'working', event: 'busy' });
  } finally { s.close(); }
});

test('fetchOpencodeStatus falls back to the /api route shape', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/api/session/status') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ses_1: { type: 'retry' } }));
    } else { res.statusCode = 404; res.end(); }
  });
  try {
    assert.deepEqual(await fetchOpencodeStatus(s.port), { state: 'blocked', event: 'retry' });
  } finally { s.close(); }
});

test('fetchOpencodeStatus: auth-gated server returns null (discovery-only)', async () => {
  const s = await serve((_req, res) => { res.statusCode = 401; res.end(); });
  try {
    assert.equal(await fetchOpencodeStatus(s.port), null);
  } finally { s.close(); }
});

const json = (res: http.ServerResponse, body: unknown) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

test('fetchOpencodeStatus: a pending permission is blocked·approval though status says busy', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/session/status') json(res, { ses_1: { type: 'busy' } });
    else if (req.url === '/permission') json(res, [{ id: 'per_1', sessionID: 'ses_1', permission: 'external_directory' }]);
    else if (req.url === '/question') json(res, []);
    else { res.statusCode = 404; res.end(); }
  });
  try {
    assert.deepEqual(await fetchOpencodeStatus(s.port), { state: 'blocked', event: 'approval' });
  } finally { s.close(); }
});

test('fetchOpencodeStatus: a pending question is blocked·question', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/session/status') json(res, { ses_1: { type: 'busy' } });
    else if (req.url === '/permission') json(res, []);
    else if (req.url === '/question') json(res, [{ id: 'que_1', sessionID: 'ses_1' }]);
    else { res.statusCode = 404; res.end(); }
  });
  try {
    assert.deepEqual(await fetchOpencodeStatus(s.port), { state: 'blocked', event: 'question' });
  } finally { s.close(); }
});

test('fetchOpencodeStatus: without the pending routes the status map still decides', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/session/status') json(res, { ses_1: { type: 'busy' } });
    else { res.statusCode = 404; res.end(); }
  });
  try {
    assert.deepEqual(await fetchOpencodeStatus(s.port), { state: 'working', event: 'busy' });
  } finally { s.close(); }
});
