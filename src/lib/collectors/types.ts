/** The one interface every per-agent collector implements. */
import type { AgentState } from '../agents.js';
import type { UsageBucket } from './base.js';

/** What a collector learned about one running agent process. Fields left
 *  undefined are not touched on the row. */
export interface Snapshot {
  state: AgentState;
  /** what the state is about ('busy', 'tool_use', …), shown next to it */
  lastEvent: string | null;
  model?: string | null;
  tokens?: number;
  cost?: number;
  /** usage history key + per-minute buckets (see AgentSession.usage) */
  usage?: { key: string; buckets: UsageBucket[] };
  /** the agent's own session id, so later hook events can find this row */
  sessionId?: string;
}

/** What a collector is told about the process it is reading. */
export interface CollectCtx {
  pid: number;
  /** the process's command and params, as discovery saw them */
  command: string;
  env: NodeJS.ProcessEnv;
  now: number;
}

export interface Collector {
  /** Snapshot for one live process, or null to leave its row as discovery made it. Never throws. */
  snapshot(ctx: CollectCtx): Promise<Snapshot | null>;
  /** Drop any per-process cache once the process is gone. */
  forget(pid: number): void;
}
