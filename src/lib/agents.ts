/**
 * Per-agent-session state, folded from Claude Code's OpenTelemetry export.
 *
 * The pattern (after Herdr's status sidebar and the OTel dashboards):
 * state first, numbers second. Events drive working/blocked/idle/done;
 * metric deltas (cost, tokens) are the secondary line on each row.
 * Pure logic — no React/Ink, no I/O — so it stays testable.
 */
import type { EventRecord, MetricPoint } from './otlp.js';
import type { ColorSlot } from './theme.js';
import type { Snapshot } from './collectors/types.js';
import {
  AGENT_KINDS, ENABLE_VARS, KNOWN_AGENTS, PRICED_KINDS, TELEMETRY_PREFIXES, isHelperProcess, kindForService,
  type AgentKind,
} from './known-agents.js';

export type { AgentKind };
export { PRICED_KINDS };
export type AgentState = 'working' | 'blocked' | 'idle' | 'done';

export interface AgentSession {
  id: string;
  kind: AgentKind;
  /** last-seen model, when reported */
  model: string | null;
  state: AgentState;
  /** total tokens this session (input + output + cache), from metric deltas */
  tokens: number;
  /** total cost in USD, from metric deltas */
  cost: number;
  /** repo/project directory, when reported */
  cwd: string | null;
  /** first telemetry seen (ms) */
  startedAt: number;
  /** last event or metric seen (ms) */
  lastActivityAt: number;
  /** last event name, for the row's activity hint */
  lastEvent: string | null;
  /** commits created this session (claude_code.commit.count telemetry) */
  commits: number;
  /** pull requests created this session (claude_code.pull_request.count) */
  prs: number;
  /** timestamped usage read from the session's own record (Claude
   *  transcripts). When set, usage history is stored from these buckets
   *  (idempotent) instead of from tokens/cost deltas. */
  usage?: { key: string; buckets: import('./collectors/base.js').UsageBucket[] };
  /** what the state is about, from the agent's own report (`approval`,
   *  `tool:bash`, `streaming`, …), shown next to the state */
  detail?: string | null;
  /** time (ms) of the last `agent_state` event. Set once an agent reports
   *  its own state: from then on that report wins over the guesses made
   *  from other events and from silence. */
  stateAt?: number;
  /** the agent's own session id, so later hook events can find this row */
  sessionId?: string | null;
}

/** no signal for this long → idle (events export every ~5s by default) */
export const IDLE_AFTER_MS = 30_000;
/** idle for this long → done (session probably ended) */
export const DONE_AFTER_MS = 10 * 60_000;
/** drop sessions with no signal for this long */
export const PRUNE_AFTER_MS = 60 * 60_000;
/** an agent that reports its own state repeats it every 15s; after three
 *  missed repeats the report is stale (the agent was killed or hung) */
export const STALE_AFTER_MS = 45_000;

const sessionId = (attrs: Record<string, string>): string =>
  attrs['session.id'] || attrs['ccr.session.id'] || 'unknown';

/** The name without its agent prefix (`token.usage`), or null when the name
 *  isn't one of ours. Docent and Antigravity mirror Claude Code's names
 *  under their own prefixes (`docent.token.usage`, `antigravity.token.usage`).
 *  The prefixes live in known-agents.ts. */
export function telemetryName(name: string): string | null {
  const prefix = TELEMETRY_PREFIXES.find((p) => name.startsWith(p));
  return prefix ? name.slice(prefix.length) : null;
}

const kindOf = (attrs: Record<string, string>): AgentKind => kindForService(attrs['service.name'] ?? '');

/** Fold metric deltas into the per-session totals. Cumulative sums are
 *  tracked per session+metric+attribute-set and converted to deltas. */
export function applyMetrics(
  sessions: Map<string, AgentSession>,
  points: MetricPoint[],
  cumulativeSeen: Map<string, number>,
  nowMs = Date.now()
): void {
  for (const p of points) {
    const name = telemetryName(p.name);
    if (name == null) continue;
    const id = sessionId(p.attrs);
    const s = ensure(sessions, id, p.attrs, nowMs);
    let delta = p.value;
    if (p.cumulative) {
      const key = `${id}|${p.name}|${JSON.stringify(p.attrs)}`;
      const prev = cumulativeSeen.get(key) ?? 0;
      delta = Math.max(0, p.value - prev);
      cumulativeSeen.set(key, p.value);
    }
    switch (name) {
      case 'cost.usage':
        s.cost += delta;
        break;
      case 'token.usage':
        s.tokens += delta;
        break;
      case 'commit.count':
        s.commits += delta;
        break;
      case 'pull_request.count':
        s.prs += delta;
        break;
    }
    if (p.attrs['model']) s.model = p.attrs['model'];
    s.lastActivityAt = Math.max(s.lastActivityAt, nowMs);
    if (s.stateAt == null && (s.state === 'idle' || s.state === 'done')) s.state = 'working';
  }
}

/** Fold events into state transitions (working / blocked) and identity. */
export function applyEvents(sessions: Map<string, AgentSession>, events: EventRecord[]): void {
  for (const e of events) {
    const name = telemetryName(e.name);
    if (name == null) continue;
    const id = sessionId(e.attrs);
    const s = ensure(sessions, id, e.attrs, e.timeMs);
    s.lastActivityAt = Math.max(s.lastActivityAt, e.timeMs);
    s.lastEvent = name;
    if (e.attrs['model']) s.model = e.attrs['model'];
    if (name === 'agent_state') {
      // the agent's own word on its state: working, blocked, idle or error
      if (e.timeMs < (s.stateAt ?? 0)) continue; // an older report arriving late
      s.stateAt = e.timeMs;
      const state = e.attrs['state'];
      const reason = e.attrs['reason'] || null;
      if (state === 'error') {
        s.state = 'blocked';
        s.detail = reason ?? 'error';
      } else if (state === 'working' || state === 'blocked' || state === 'idle') {
        s.state = state;
        s.detail = reason;
      }
      continue;
    }
    if (name === 'session_end') {
      s.state = 'done';
      s.detail = null;
      s.stateAt = Math.max(s.stateAt ?? 0, e.timeMs);
      continue;
    }
    // an agent that reports its own state isn't second-guessed from its other events
    if (s.stateAt != null) continue;
    switch (name) {
      case 'user_prompt':
      case 'api_request':
      case 'tool_result':
        s.state = 'working';
        break;
      case 'api_error':
        // an errored turn is waiting on the user to retry
        s.state = 'blocked';
        break;
      case 'tool_decision':
        if (e.attrs['decision'] === 'reject' || e.attrs['source'] === 'user_reject') s.state = 'blocked';
        break;
    }
  }
}

function ensure(
  sessions: Map<string, AgentSession>,
  id: string,
  attrs: Record<string, string>,
  nowMs: number
): AgentSession {
  let s = sessions.get(id);
  if (!s) {
    s = {
      id,
      kind: kindOf(attrs),
      model: attrs['model'] ?? null,
      state: 'working',
      tokens: 0,
      cost: 0,
      cwd: attrs['vcs.repository.name'] ?? attrs['cwd'] ?? null,
      startedAt: nowMs,
      lastActivityAt: nowMs,
      lastEvent: null,
      commits: 0,
      prs: 0,
    };
    sessions.set(id, s);
  }
  return s;
}

/** Apply staleness timeouts and drop long-gone sessions (call ~1/s). */
export function tickStates(sessions: Map<string, AgentSession>, nowMs = Date.now()): void {
  for (const [id, s] of sessions) {
    const quiet = nowMs - s.lastActivityAt;
    if (quiet > PRUNE_AFTER_MS) {
      sessions.delete(id);
      continue;
    }
    if (s.stateAt != null) {
      // a reported state holds while its repeats keep coming, however long
      // the turn, the tool run or the approval wait takes
      if (s.state !== 'done' && s.detail !== 'stale' && nowMs - s.stateAt > STALE_AFTER_MS) {
        s.state = 'idle';
        s.detail = 'stale';
      }
    } else if (s.state === 'working' && quiet > IDLE_AFTER_MS) {
      s.state = 'idle';
    }
    if (s.state === 'idle' && quiet > DONE_AFTER_MS) s.state = 'done';
  }
}

/** Apply a collector's snapshot to the process-discovered row for this pid.
 *  Only that row is touched; undefined fields, detail and stateAt (the
 *  agent's own telemetry report) are left alone. No kind check is needed:
 *  the scan only calls a process's own kind's collector. */
export function applySnapshot(
  sessions: Map<string, AgentSession>,
  pid: number,
  snap: Snapshot,
  nowMs = Date.now()
): void {
  const s = sessions.get(`pid:${pid}`);
  if (!s) return;
  s.state = snap.state;
  s.lastEvent = snap.lastEvent;
  s.lastActivityAt = nowMs;
  if (snap.model) s.model = snap.model;
  if (snap.tokens !== undefined) s.tokens = snap.tokens;
  if (snap.cost !== undefined) s.cost = snap.cost;
  if (snap.usage !== undefined) s.usage = snap.usage;
  if (snap.sessionId !== undefined) s.sessionId = snap.sessionId;
}

/** A local process, as reported by systeminformation. */
export interface AgentProc {
  pid: number;
  name: string;
  command?: string;
  /** arguments — si truncates `command` on macOS, the flags live here */
  params?: string;
  /** directory of the executable (`si`'s `path`). macOS app processes
   *  report no path in `command`, so the .app check looks here. */
  path?: string;
  parentPid?: number;
  /** process exports telemetry: its telemetry row represents it, not a pid row */
  exportsTelemetry?: boolean;
}

/** Which agent a process is, or null. Helper processes, such as Claude's
 *  browser bridge and docent's serve daemon, are not sessions. The list is
 *  in known-agents.ts. */
export const procKind = (p: AgentProc): AgentKind | null => {
  const cmd = `${p.command ?? ''} ${p.params ?? ''}`.toLowerCase();
  if (isHelperProcess(cmd)) return null;
  // Desktop apps are not CLI agent sessions. Claude.app's main process is
  // named "Claude", for example. si gives app processes a bare `command` and
  // puts the app's directory in `path` ("…/Claude.app/Contents/MacOS", with
  // no trailing slash), so both are checked.
  const path = (p.path ?? '').toLowerCase();
  if (path.includes('.app/contents/macos') || cmd.includes('.app/contents/macos/')) return null;
  const name = p.name.toLowerCase();
  for (const kind of AGENT_KINDS) {
    const proc = KNOWN_AGENTS[kind].process;
    const names = 'aliases' in proc && proc.aliases ? [proc.name, ...proc.aliases] : [proc.name];
    for (const want of names) {
      if (name === want || new RegExp(`(^|[\\s/])${want}(\\s|$)`).test(cmd)) return kind;
    }
  }
  return null;
};

/** Proactively list running agent processes, even when they export no
 *  telemetry or sit idle between turns. Discovered rows use `pid:<pid>`
 *  ids so they never collide with telemetry session ids; they stay idle
 *  while the process lives and disappear when it exits. */
export function discoverAgents(
  sessions: Map<string, AgentSession>,
  procs: AgentProc[],
  nowMs = Date.now()
): void {
  const kinds = new Map<number, AgentKind>();
  const parents = new Map<number, number>();
  for (const p of procs) {
    parents.set(p.pid, p.parentPid ?? 0);
    const k = procKind(p);
    if (k) kinds.set(p.pid, k);
  }
  // an agent process nested under another agent of the same kind is a
  // wrapper/worker of that session, not a session of its own
  const nested = (pid: number, kind: AgentKind): boolean => {
    const seen = new Set<number>();
    let cur = parents.get(pid) ?? 0;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (kinds.get(cur) === kind) return true;
      cur = parents.get(cur) ?? 0;
    }
    return false;
  };
  const alive = new Set<string>();
  for (const p of procs) {
    const kind = kinds.get(p.pid);
    if (!kind) continue;
    if (p.exportsTelemetry) continue; // its telemetry row represents it
    if (nested(p.pid, kind)) continue;
    const id = `pid:${p.pid}`;
    alive.add(id);
    const s = sessions.get(id);
    if (s) {
      s.lastActivityAt = nowMs; // still running: keep it listed, never "done"
    } else {
      sessions.set(id, {
        id,
        kind,
        model: null,
        state: 'idle',
        tokens: 0,
        cost: 0,
        cwd: null,
        startedAt: nowMs,
        lastActivityAt: nowMs,
        lastEvent: null,
        commits: 0,
        prs: 0,
      });
    }
  }
  for (const id of sessions.keys()) {
    if (id.startsWith('pid:') && !alive.has(id)) sessions.delete(id);
  }
}

/** Sessions ordered for display: needs-you first, then working, then quiet. */
export function sortSessions(sessions: Map<string, AgentSession>): AgentSession[] {
  const rank: Record<AgentState, number> = { blocked: 0, working: 1, idle: 2, done: 3 };
  return [...sessions.values()].sort(
    (a, b) => rank[a.state] - rank[b.state] || b.lastActivityAt - a.lastActivityAt
  );
}

/** The STATE column text: the state, plus what it's about when the agent
 *  says (`blocked·approval`, `working·bash`). The `tool:` and `server:`
 *  prefixes are dropped, since the tool or step name says enough
 *  (`working·index` for docent's `server:index`). */
export function stateLabel(s: Pick<AgentSession, 'state' | 'detail'>): string {
  if (!s.detail) return s.state;
  return `${s.state}·${s.detail.replace(/^(tool|server):/, '')}`;
}

/** Status glyph per state — hive markers, so the rows speak the same
 *  language as the session hive above them: filled working, hollow idle. */
export const STATE_GLYPH: Record<AgentState, string> = {
  working: '⬢',
  idle: '⬡',
  done: '✓',
  blocked: '!',
};

/** Semantic colour slot per state (mono themes collapse them like everything else). */
export const STATE_SLOT: Record<AgentState, ColorSlot> = {
  working: 'ok',
  idle: 'muted',
  done: 'accent',
  blocked: 'warn',
};

/** Semantic colour slot per agent kind: every known tool gets its own colour
 *  (mono themes collapse them like everything else). */
export const KIND_SLOT = Object.fromEntries(
  AGENT_KINDS.map((k) => [k, KNOWN_AGENTS[k].slot])
) as Record<AgentKind, ColorSlot>;

/** One hive node per session: working agents light up filled in their kind
 *  colour, blocked ones in warn; quiet sessions stay hollow and muted.
 *  Ordered like the rows (sortSessions), so node N is row N. */
export interface AgentHiveCell {
  kind: AgentKind;
  state: AgentState;
  glyph: string;
  slot: ColorSlot;
}

export function sessionHive(sessions: Map<string, AgentSession>): AgentHiveCell[] {
  return sortSessions(sessions).map((s) => {
    const lit = s.state === 'working' || s.state === 'blocked';
    return {
      kind: s.kind,
      state: s.state,
      glyph: lit ? '⬢' : '⬡',
      slot: s.state === 'working' ? KIND_SLOT[s.kind] : s.state === 'blocked' ? 'warn' : 'muted',
    };
  });
}

/** Compact token count: 1234 → 1.2k, 2_500_000 → 2.5M */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) n = 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtCost(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) usd = 0;
  return `$${usd.toFixed(2)}`;
}

/** A session id cut to the 8-wide SESSION column, keeping the part that tells
 *  sessions apart: a UUID's random head (claude), a pid row's whole pid, or
 *  the tail of an id whose head is shared. Docent's `cli-<nanos>-<pid>` ids
 *  all start `cli-1796…` for days at a time, so their pid tail is shown. */
export function shortId(id: string): string {
  if (id.startsWith('pid:')) {
    const pid = id.slice(4);
    return pid.length <= 6 ? `p:${pid}` : pid.slice(-8);
  }
  if (id.length <= 8) return id;
  if (/^[0-9a-f]{8}/i.test(id)) return id.slice(0, 8);
  const tail = id.slice(id.lastIndexOf('-') + 1);
  return '…' + tail.slice(-7);
}

/** Compact model name for the row: strip provider prefix, the claude- brand
 *  and snapshot dates, compact versions. claude-sonnet-4-5-20250929 →
 *  sonnet-4.5, claude-3-5-haiku-20241022 → haiku-3.5,
 *  anthropic/claude-opus-4-5 → opus-4.5. Non-claude names keep their shape
 *  (gpt-5.1-codex stays gpt-5.1-codex). */
export function shortModel(model: string): string {
  let m = model.trim();
  if (!m) return m;
  // provider prefix (opencode-style ids): anthropic/claude-… → claude-…
  const slash = m.lastIndexOf('/');
  if (slash >= 0) m = m.slice(slash + 1);
  // snapshot suffixes: -20251101, @20250929, -2025-11-01, -latest
  m = m
    .replace(/[-@]20\d{6}$/, '')
    .replace(/-20\d{2}-\d{2}-\d{2}$/, '')
    .replace(/-latest$/, '');
  m = m.replace(/^claude[-_]/, '');
  // older naming puts the version first: 3-5-haiku → haiku-3-5
  const pre = m.match(/^(\d+(?:-\d+)*)-(opus|sonnet|haiku)(.*)$/);
  if (pre) m = `${pre[2]}-${pre[1]}${pre[3]}`;
  // numeric version parts join with dots: sonnet-4-5 → sonnet-4.5
  return m.replace(/(\d)-(?=\d)/g, '$1.');
}

/** One-line fleet rollup for the Agents tile title: session count, how
 *  many need you, total cost and commits/PRs created. Cost is omitted
 *  while the total rounds to $0.00 — most sessions (subscription plans,
 *  unpriced models) report no cost, and a "$0.00" would just pad the title.
 *  Empty string when there are no sessions. */
export function agentsRollup(sessions: AgentSession[]): string {
  if (sessions.length === 0) return '';
  const parts = [`${sessions.length} session${sessions.length === 1 ? '' : 's'}`];
  const blocked = sessions.filter((s) => s.state === 'blocked').length;
  if (blocked > 0) parts.push(`${blocked} blocked`);
  const cost = sessions.reduce((a, s) => a + s.cost, 0);
  if (cost >= 0.005) parts.push(fmtCost(cost));
  const commits = sessions.reduce((a, s) => a + s.commits, 0);
  const prs = sessions.reduce((a, s) => a + s.prs, 0);
  if (commits > 0) parts.push(`${commits} commit${commits === 1 ? '' : 's'}`);
  if (prs > 0) parts.push(`${prs} PR${prs === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

/** Empty-state text. When the shell already exports the telemetry vars
 *  (e.g. from ~/.zshrc), everything is set up and hivemon is just waiting
 *  for the first data, like a fresh analytics property; otherwise show the
 *  setup snippet — graceful degradation. */
export function telemetryHint(
  port: number,
  configured = ENABLE_VARS.some((v) => process.env[v] === '1')
): string[] {
  if (configured) {
    return [
      'no telemetry data yet',
      'waiting for the first agent — start claude, docent, opencode or agy',
      `listening on 127.0.0.1:${port}`,
    ];
  }
  return [
    'no telemetry data yet — run `hivemon setup`, or in the shell you run claude from:',
    ...ENABLE_VARS.map((v) => `export ${v}=1`),
    'export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp',
    'export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf',
    `export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:${port}`,
    'export OTEL_METRIC_EXPORT_INTERVAL=10000',
  ];
}

/** Row of the agent cursor: the session with `id`, else the first row. */
export function agentCursorIndex(sessions: AgentSession[], id: string | null): number {
  if (!sessions.length) return -1;
  const i = id == null ? 0 : sessions.findIndex((s) => s.id === id);
  return i === -1 ? 0 : i;
}

/** Move the agent cursor by `delta` rows, clamped; returns the session id to
 *  track next, so the pick survives the list re-sorting. */
export function stepAgentCursor(sessions: AgentSession[], id: string | null, delta: number): string | null {
  if (!sessions.length) return null;
  const next = Math.min(sessions.length - 1, Math.max(0, agentCursorIndex(sessions, id) + delta));
  return sessions[next].id;
}

/** First row shown so `cursor` stays inside a window of `rows` rows. */
export function scrollStart(cursor: number, rows: number, total: number): number {
  if (rows <= 0 || total <= rows) return 0;
  return Math.min(total - rows, Math.max(0, cursor - rows + 1));
}
