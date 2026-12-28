import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverAgents, type AgentSession } from '../src/lib/agents.js';
import { parseLogs } from '../src/lib/otlp.js';

test('discoverAgents lists running claude processes as idle sessions', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 100, name: 'claude', command: 'claude --continue' },
    { pid: 200, name: 'node', command: 'node /usr/local/bin/claude' },
    { pid: 300, name: 'node', command: 'node dist/index.js' },
  ], 1000);
  assert.deepEqual([...sessions.keys()].sort(), ['pid:100', 'pid:200']);
  assert.equal(sessions.get('pid:100')!.state, 'idle');
});

test('discoverAgents labels gemini and antigravity, and skips the Antigravity IDE', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'node', command: 'node /usr/local/bin/gemini' },
    // real si shape: bare command, exe directory in `path` (Homebrew cask)
    { pid: 2, name: 'antigravity', command: 'antigravity', params: '',
      path: '/opt/homebrew/Caskroom/antigravity-cli/1.5.29,4984632496750592' },
    { pid: 3, name: 'Antigravity', command: 'Antigravity', params: '',
      path: '/Applications/Antigravity.app/Contents/MacOS' },
    // Linux/installer binary runs as `agy`
    { pid: 4, name: 'agy', command: 'agy', params: '', path: '/home/u/.local/bin' },
  ], 1000);
  assert.equal(sessions.get('pid:1')!.kind, 'gemini');
  assert.equal(sessions.get('pid:2')!.kind, 'antigravity');
  assert.equal(sessions.get('pid:3'), undefined);
  assert.equal(sessions.get('pid:4')!.kind, 'antigravity');
});

test('discoverAgents labels docent and opencode by their own kind', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'docent', command: 'docent' },
    { pid: 2, name: 'docent', command: 'docent -m smartloop.api.project_agent --project x' },
    { pid: 3, name: 'opencode', command: 'opencode' },
  ], 1000);
  assert.equal(sessions.get('pid:1')!.kind, 'docent');
  // the module worker is a helper of the session, not a session of its own
  assert.equal(sessions.get('pid:2'), undefined);
  assert.equal(sessions.get('pid:3')!.kind, 'opencode');
});

test('discoverAgents skips the claude browser bridge (--chrome-native-host)', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'claude', command: '/Users/x/.local/bin/claude --chrome-native-host' },
    { pid: 2, name: 'claude', command: 'claude' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:2']);
});

test('discoverAgents skips the codex app-server daemon, keeping only the TUI', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'codex', parentPid: 1,
      command: '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --analytics-default-enabled --managed-daemon' },
    { pid: 2, name: 'codex', parentPid: 1,
      command: '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server daemon pid-update-loop' },
    { pid: 3, name: 'codex', command: 'codex' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:3']);
  assert.equal(sessions.get('pid:3')?.kind, 'codex');
});

test('discoverAgents produces no rows when only the codex daemon is running', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'codex', parentPid: 1,
      command: '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --analytics-default-enabled --managed-daemon' },
    { pid: 2, name: 'codex', parentPid: 1,
      command: '/Users/x/.codex/packages/app-server-daemon/releases/0.178.0-aarch64-apple-darwin/bin/codex app-server daemon pid-update-loop' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], []);
});

test('discoverAgents skips the Claude desktop app (process named "Claude")', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    // real si shape: app processes carry no path in `command`, only in `path`
    { pid: 1, name: 'Claude', command: 'Claude', params: '',
      path: '/Applications/Claude.app/Contents/MacOS' },
    { pid: 2, name: 'claude', command: 'claude', params: '', path: '' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:2']);
});

test('discoverAgents skips the Claude desktop app even when si truncates the name', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'Claude Helper', command: 'Claude', params: '',
      path: '/Applications/Claude.app/Contents/MacOS' },
    // the command check stays as a fallback for full-path commands
    { pid: 2, name: 'claude', command: '/Applications/Claude.app/Contents/MacOS/Claude' },
    { pid: 3, name: 'claude', command: '/Users/x/.local/bin/claude' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:3']);
});

test('discoverAgents sees the bridge flag in params (si truncates command)', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'claude', command: 'claude', params: '--chrome-native-host' },
    { pid: 2, name: 'claude', command: 'claude', params: '' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:2']);
});

test('discoverAgents skips docent internal helpers (serve daemon, module workers)', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'docent', command: 'docent', parentPid: 10 },
    { pid: 2, name: 'docent __agent-serve', command: 'docent __agent-serve', parentPid: 1 },
    { pid: 3, name: 'docent', command: 'docent', params: '-m smartloop.api.project_agent --project x', parentPid: 2 },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:1']);
});

test('discoverAgents collapses an agent nested under another of the same kind', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'claude', command: 'claude', parentPid: 10 },
    { pid: 2, name: 'claude', command: 'claude', parentPid: 1 },
    { pid: 10, name: 'zsh', command: '-zsh', parentPid: 9 },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:1']);
});

test('discoverAgents leaves telemetry-exporting processes to their telemetry row', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [
    { pid: 1, name: 'claude', command: 'claude', exportsTelemetry: true },
    { pid: 2, name: 'claude', command: 'claude' },
  ], 1000);
  assert.deepEqual([...sessions.keys()], ['pid:2']);
  // and a pid row disappears once the process starts exporting
  discoverAgents(sessions, [
    { pid: 2, name: 'claude', command: 'claude', exportsTelemetry: true },
  ], 2000);
  assert.equal(sessions.size, 0);
});

test('discoverAgents keeps live rows fresh and drops exited processes', () => {
  const sessions = new Map<string, AgentSession>();
  discoverAgents(sessions, [{ pid: 100, name: 'claude' }], 1000);
  discoverAgents(sessions, [{ pid: 100, name: 'claude' }], 2000);
  assert.equal(sessions.get('pid:100')!.lastActivityAt, 2000);
  discoverAgents(sessions, [], 3000);
  assert.equal(sessions.size, 0);
});

test('discoverAgents never touches telemetry sessions', () => {
  const sessions = new Map<string, AgentSession>();
  sessions.set('abc', {
    id: 'abc', kind: 'claude', model: null, state: 'working',
    tokens: 5, cost: 0.1, cwd: null, startedAt: 1, lastActivityAt: 1, lastEvent: null,
  });
  discoverAgents(sessions, [], 2000);
  assert.equal(sessions.get('abc')!.state, 'working');
});

test('parseLogs: bare event.name with full name in the body', () => {
  const events = parseLogs({
    resourceLogs: [{
      scopeLogs: [{
        logRecords: [{
          body: { stringValue: 'claude_code.user_prompt' },
          attributes: [
            { key: 'event.name', value: { stringValue: 'user_prompt' } },
            { key: 'session.id', value: { stringValue: 's1' } },
          ],
        }],
      }],
    }],
  });
  assert.equal(events[0].name, 'claude_code.user_prompt');
});

test('parseLogs: bare event.name without a body gets the claude_code. prefix', () => {
  const events = parseLogs({
    resourceLogs: [{
      scopeLogs: [{
        logRecords: [{
          attributes: [{ key: 'event.name', value: { stringValue: 'api_error' } }],
        }],
      }],
    }],
  });
  assert.equal(events[0].name, 'claude_code.api_error');
});
