/**
 * Every agent hivemon knows about, and the facts it needs about each one.
 *
 * Adding an agent starts here. AgentKind is derived from this table's keys, so
 * the compiler points at every place that still needs a case for it (theme
 * colours, for example). Pure data and small lookups, no I/O.
 */
import type { ColorSlot } from './theme.js';

/** How an agent decides whether to export OpenTelemetry. */
export type TelemetryGate =
  /** exports only when this env var is `1` (plus the standard OTEL_* vars) */
  | { kind: 'env'; enableVar: string }
  /** never reaches hivemon as a session row, so its process row always stays */
  | { kind: 'never'; why: string };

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
  },
  codex: {
    process: { name: 'codex', helpers: [] },
    telemetry: {
      serviceName: 'codex',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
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
  },
  cursor: {
    // The CLI agent. Plain `cursor` is the editor and must not match.
    process: { name: 'cursor-agent', helpers: [] },
    telemetry: {
      serviceName: 'cursor-agent',
      prefix: null,
      gate: { kind: 'never', why: 'not read by hivemon yet' },
    },
    slot: 'agents',
    priced: false,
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
