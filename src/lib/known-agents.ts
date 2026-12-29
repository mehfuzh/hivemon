/**
 * Every agent hivemon knows about, and the facts it needs about each one.
 *
 * Adding an agent starts here. AgentKind is derived from this table's keys, so
 * the compiler points at every place that still needs a case for it (theme
 * colours, for example). Pure data and small lookups, no I/O.
 */
import os from 'node:os';
import path from 'node:path';
import type { ColorSlot } from './theme.js';

/** How an agent decides whether to export OpenTelemetry. */
export type TelemetryGate =
  /** exports only when this env var is `1` (plus the standard OTEL_* vars) */
  | { kind: 'env'; enableVar: string }
  /** never reaches hivemon as a session row, so its process row always stays */
  | { kind: 'never'; why: string };

/** Where an agent keeps its own data, read without any setup. */
export interface LocalData {
  /** home dir: `env` overrides it when set and non-empty; otherwise `dir` under the user's home.
   *  `sub` is appended to the env value (for XDG-style vars such as XDG_DATA_HOME). */
  home: { env: string | null; sub?: string; dir: string };
  /** session data under home, and its shape */
  sessions: { path: string; format: 'jsonl' | 'json' | 'sqlite' | 'txt' };
  /** how a running process is matched to its session: `port` means the
   *  process's own local server, found through its --port flag */
  match: 'pid-file' | 'pid-lock' | 'cwd' | 'port';
  /** whether "waiting on the user" can be read without setup */
  blocked: 'reported' | 'guessed' | 'unknown';
}

export interface KnownAgent {
  process: {
    /** process name, or a whole word in its command line */
    name: string;
    /** alternate binary names for the same agent (e.g. `agy` for `antigravity`) */
    aliases?: readonly string[];
    /** helper processes of this agent that aren't sessions (matched
     *  against the lowercased command line) */
    helpers: readonly RegExp[];
  };
  telemetry: {
    /** substring of the OTLP `service.name` resource attribute */
    serviceName: string;
    /** metric/event name prefix (`claude_code.` → `claude_code.token.usage`),
     *  or null when its telemetry carries none of the names hivemon reads */
    prefix: string | null;
    gate: TelemetryGate;
  };
  /** colour slot for its rows and activity hexagons */
  slot: ColorSlot;
  /** reports a cost per session (docent keeps pricing inside its framework,
   *  opencode sends none) */
  priced: boolean;
  /** its own session data on disk, or null when it has none */
  local: LocalData | null;
}

export const KNOWN_AGENTS = {
  claude: {
    process: { name: 'claude', helpers: [/--chrome-native-host/] },
    telemetry: {
      serviceName: 'claude',
      prefix: 'claude_code.',
      gate: { kind: 'env', enableVar: 'CLAUDE_CODE_ENABLE_TELEMETRY' },
    },
    slot: 'claude',
    priced: true,
    // match: sessions/<pid>.json names the session and reports waiting
    local: {
      home: { env: 'CLAUDE_CONFIG_DIR', dir: '.claude' },
      sessions: { path: 'projects', format: 'jsonl' },
      match: 'pid-file',
      blocked: 'reported',
    },
  },
  docent: {
    // `docent agent serve` daemon and its python module workers
    process: { name: 'docent', helpers: [/__agent-serve/, /-m\s+smartloop\./] },
    telemetry: {
      serviceName: 'docent',
      prefix: 'docent.',
      gate: { kind: 'env', enableVar: 'DOCENT_ENABLE_TELEMETRY' },
    },
    slot: 'docent',
    priced: false,
    // no local data: its state arrives through telemetry
    local: null,
  },
  opencode: {
    process: { name: 'opencode', helpers: [] },
    telemetry: {
      serviceName: 'opencode',
      prefix: null,
      gate: {
        kind: 'never',
        why: 'no switch: exports its own logs and traces whenever OTEL_EXPORTER_OTLP_ENDPOINT is set, '
          + 'with no metrics and none of the event names hivemon reads',
      },
    },
    slot: 'opencode',
    priced: false,
    local: {
      home: { env: 'XDG_DATA_HOME', sub: 'opencode', dir: '.local/share/opencode' },
      sessions: { path: 'opencode.db', format: 'sqlite' },
      // live state, including pending approvals and questions, comes from
      // the process's own server, so only one started with --port
      match: 'port',
      blocked: 'reported',
    },
  },

  // Process-only agents: listed and counted from the process table, with no
  // telemetry yet. They share the Agents tile's colour until they get their own.
  copilot: {
    process: { name: 'copilot', helpers: [] },
    telemetry: {
      serviceName: 'copilot',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
    // match: session-state/<id>/inuse.<pid>.lock
    local: {
      home: { env: 'COPILOT_HOME', dir: '.copilot' },
      sessions: { path: 'session-state', format: 'jsonl' },
      match: 'pid-lock',
      blocked: 'reported',
    },
  },
  codex: {
    // `codex app-server` daemon outlives the TUI and is re-parented to pid 1
    process: { name: 'codex', helpers: [/\sapp-server(\s|$)/] },
    telemetry: {
      serviceName: 'codex',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
    // match: the process's start time and cwd against session_meta, the
    // first line of each rollout
    local: {
      home: { env: 'CODEX_HOME', dir: '.codex' },
      sessions: { path: 'sessions', format: 'jsonl' },
      match: 'cwd',
      blocked: 'guessed',
    },
  },
  gemini: {
    process: { name: 'gemini', helpers: [] },
    telemetry: {
      serviceName: 'gemini',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
    local: {
      home: { env: null, dir: '.gemini' },
      sessions: { path: 'tmp', format: 'json' },
      match: 'cwd',
      blocked: 'unknown',
    },
  },
  cursor: {
    // The CLI agent. Plain `cursor` is the editor and must not match.
    process: { name: 'cursor-agent', aliases: ['grok'], helpers: [] },
    telemetry: {
      serviceName: 'cursor-agent',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
    // Two layouts. Newer installs run on the Grok agent host, which can also be
    // started as `grok` (and as `agent`, left out as too generic). It lists the
    // pid in ~/.grok/active_sessions.json (GROK_HOME overrides) and logs turns
    // to ~/.grok/logs/unified.jsonl. Older installs write per-chat .txt
    // transcripts under projects/<cwd slug>/agent-transcripts, matched by the
    // process start time. Neither shows a pending approval, so blocked stays
    // unknown.
    local: {
      home: { env: null, dir: '.cursor' },
      sessions: { path: 'projects', format: 'txt' },
      match: 'cwd',
      blocked: 'unknown',
    },
  },
  antigravity: {
    // Antigravity CLI. Runs as `antigravity` (Homebrew cask) or `agy` (Linux/installer).
    process: { name: 'antigravity', aliases: ['agy'], helpers: [] },
    telemetry: {
      serviceName: 'antigravity',
      prefix: 'antigravity.',
      gate: { kind: 'env', enableVar: 'ANTIGRAVITY_ENABLE_TELEMETRY' },
    },
    slot: 'antigravity',
    priced: false,
    local: {
      home: { env: null, dir: '.gemini/antigravity-cli' },
      sessions: { path: 'conversation_summaries.db', format: 'sqlite' },
      match: 'cwd',
      blocked: 'unknown',
    },
  },
} as const satisfies Record<string, KnownAgent>;

export type AgentKind = keyof typeof KNOWN_AGENTS;

/** All kinds, in table order (process matching tries them in this order). */
export const AGENT_KINDS = Object.keys(KNOWN_AGENTS) as AgentKind[];

/** Telemetry with an unrecognised service.name is treated as Claude Code's,
 *  which is what older Claude Code builds and other OTLP senders look like. */
export const DEFAULT_TELEMETRY_KIND: AgentKind = 'claude';

const entries = Object.entries(KNOWN_AGENTS) as Array<[AgentKind, KnownAgent]>;

/** The agent kind behind an OTLP `service.name`. Agents other than the
 *  default are checked first, so `claude` can't shadow a more specific name. */
export function kindForService(serviceName: string): AgentKind {
  const hit = entries.find(([k, a]) => k !== DEFAULT_TELEMETRY_KIND && serviceName.includes(a.telemetry.serviceName));
  return hit ? hit[0] : DEFAULT_TELEMETRY_KIND;
}

/** Name prefixes of the agents whose telemetry hivemon reads. */
export const TELEMETRY_PREFIXES: readonly string[] = entries.flatMap(([, a]) => (a.telemetry.prefix ? [a.telemetry.prefix] : []));

/** Each agent's telemetry switch env var, or null when it has none. */
export function enableVar(kind: AgentKind): string | null {
  const gate: TelemetryGate = KNOWN_AGENTS[kind].telemetry.gate;
  return gate.kind === 'env' ? gate.enableVar : null;
}

/** All telemetry switch env vars, in table order. */
export const ENABLE_VARS: readonly string[] = AGENT_KINDS.flatMap((k) => enableVar(k) ?? []);

/** Is this command line one of some agent's helper processes? */
export function isHelperProcess(lowerCommand: string): boolean {
  return entries.some(([, a]) => a.process.helpers.some((re) => re.test(lowerCommand)));
}

/** Kinds that report a cost. */
export const PRICED_KINDS: readonly AgentKind[] = AGENT_KINDS.filter((k) => KNOWN_AGENTS[k].priced);

/** The agent's data home: its env override when set (plus `sub`), else `dir` under `home`.
 *  Null for agents with no local data. */
export function agentHome(kind: AgentKind, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | null {
  const local: LocalData | null = KNOWN_AGENTS[kind].local;
  if (!local) return null;
  const override = local.home.env ? env[local.home.env]?.trim() : '';
  if (override) return local.home.sub ? path.join(override, local.home.sub) : override;
  return path.join(home, local.home.dir);
}
