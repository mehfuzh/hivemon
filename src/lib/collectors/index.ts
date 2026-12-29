/** The collector registry: one entry per agent kind. Typed as
 *  Record<AgentKind, …> so a new kind in known-agents.ts won't compile
 *  until it gets an entry here (null = discovery/telemetry only). */
import type { AgentKind } from '../known-agents.js';
import { claudeCollector } from './claude.js';
import { codexCollector } from './codex.js';
import { copilotCollector } from './copilot.js';
import { cursorCollector } from './cursor.js';
import { opencodeCollector } from './opencode.js';
import type { Collector } from './types.js';

export type { Collector, CollectCtx, Snapshot } from './types.js';

export const COLLECTORS: Record<AgentKind, Collector | null> = {
  claude: claudeCollector,
  docent: null,
  opencode: opencodeCollector,
  copilot: copilotCollector,
  codex: codexCollector,
  gemini: null,
  cursor: cursorCollector,
  antigravity: null,
};
