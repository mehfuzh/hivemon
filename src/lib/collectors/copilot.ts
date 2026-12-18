/**
 * Live status for copilot sessions, from the Copilot CLI's own session state.
 *
 * The CLI keeps each session under ~/.copilot/session-state/<id>/ and marks
 * the session a live process owns with an `inuse.<pid>.lock` file there.
 * Finding that lock ties a discovered process to its session folder; the
 * events.jsonl beside it carries what the session is doing.
 */
import { access, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { AgentState } from '../agents.js';
import { agentHome } from '../known-agents.js';
import type { Collector } from './types.js';

/** Tools whose execution waits on the user rather than the machine. Add
 *  more here as the CLI grows them; each blocks with lastEvent 'plan'. */
const USER_WAIT_TOOLS = new Set(['exit_plan_mode']);

export interface CopilotEvents {
  state: AgentState;
  lastEvent: string | null;
  model: string | null;
  tokens: number;
}

/** The session-state/<id> folder holding `inuse.<pid>.lock`, or null when
 *  no session claims the pid. Best-effort: never throws. */
export async function findCopilotSession(pid: number, home: string): Promise<string | null> {
  const root = path.join(home, 'session-state');
  const lock = `inuse.${pid}.lock`;
  let ids: string[];
  try {
    ids = await readdir(root);
  } catch {
    return null;
  }
  for (const id of ids) {
    const dir = path.join(root, id);
    try {
      const files = await readdir(dir);
      if (files.includes(lock)) return dir;
    } catch {
      // not a folder, or unreadable — skip it
    }
  }
  return null;
}

/** Read a session's events.jsonl into its live state. A permission request
 *  still awaiting its completion is blocked; so is a user-waiting tool
 *  (e.g. exit_plan_mode) with no matching execution_complete — permissions
 *  win when both are open. Otherwise an assistant turn not yet ended (or
 *  aborted) is working; otherwise idle. Empty file → null. */
export function parseCopilotEvents(text: string, nowMs: number): CopilotEvents | null {
  let sawEvent = false;
  let turnOpen = false;
  let model: string | null = null;
  let modelChanged: string | null = null;
  let tokens = 0;
  const pending = new Map<string, string>(); // requestId -> permission kind
  const waitingTools = new Set<string>(); // toolCallIds awaiting the user
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev: { type?: string; data?: Record<string, any> };
    try {
      ev = JSON.parse(line);
    } catch {
      continue; // torn line at the tail of a live log
    }
    const d = ev.data ?? {};
    switch (ev.type) {
      case 'assistant.turn_start':
        turnOpen = true;
        break;
      case 'assistant.turn_end':
      case 'abort':
        // turn IDs repeat across a session, so track by order, not by id
        turnOpen = false;
        // an ended turn isn't waiting on anyone, whatever is still open
        pending.clear();
        waitingTools.clear();
        break;
      case 'permission.requested':
        if (typeof d.requestId === 'string') pending.set(d.requestId, d.permissionRequest?.kind ?? 'unknown');
        break;
      case 'permission.completed':
        pending.delete(d.requestId);
        break;
      case 'tool.execution_start':
        if (typeof d.toolCallId === 'string' && USER_WAIT_TOOLS.has(d.toolName)) waitingTools.add(d.toolCallId);
        break;
      case 'tool.execution_complete':
        waitingTools.delete(d.toolCallId);
        break;
      case 'session.usage_record': {
        const u = d.usage;
        if (u && typeof u === 'object') {
          if (typeof u.model === 'string') model = u.model;
          tokens +=
            (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
        }
        break;
      }
      case 'session.model_change':
        if (typeof d.newModel === 'string') modelChanged = d.newModel;
        break;
    }
    sawEvent = true;
  }
  if (!sawEvent) return null;
  const blockedKind = pending.values().next().value;
  const blocked = pending.size > 0 || waitingTools.size > 0;
  const state: AgentState = blocked ? 'blocked' : turnOpen ? 'working' : 'idle';
  return {
    state,
    lastEvent:
      state === 'blocked'
        ? pending.size > 0
          ? `approval:${blockedKind}`
          : 'plan'
        : state === 'working'
          ? 'turn'
          : null,
    model: model ?? modelChanged,
    tokens,
  };
}

interface EventsCacheEntry {
  mtimeMs: number;
  size: number;
  snapshot: CopilotEvents;
}

/** The copilot collector: ties each live process to its session via the
 *  inuse lock, then reads events.jsonl, re-parsing only when it changed. */
const sessions = new Map<number, string>(); // pid -> session-state/<id> folder
const events = new Map<number, EventsCacheEntry>(); // pid -> last parse

export const copilotCollector: Collector = {
  async snapshot(ctx) {
    try {
      const home = agentHome('copilot', ctx.env);
      if (!home) return null;
      let dir = sessions.get(ctx.pid);
      if (dir) {
        // the lock still there means it's still this process's session
        const held = await access(path.join(dir, `inuse.${ctx.pid}.lock`)).then(() => true, () => false);
        if (!held) {
          sessions.delete(ctx.pid);
          events.delete(ctx.pid);
          dir = undefined;
        }
      }
      if (!dir) {
        dir = (await findCopilotSession(ctx.pid, home)) ?? undefined;
        if (!dir) return null;
        sessions.set(ctx.pid, dir);
      }
      const file = path.join(dir, 'events.jsonl');
      const st = await stat(file).catch(() => null);
      if (!st) return null;
      const hit = events.get(ctx.pid);
      const sessionId = path.basename(dir); // the session-state folder's name is the CLI's session id
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        const s = hit.snapshot;
        return { state: s.state, lastEvent: s.lastEvent, model: s.model, tokens: s.tokens, sessionId };
      }
      const parsed = parseCopilotEvents(await readFile(file, 'utf8'), ctx.now);
      if (!parsed) return null;
      events.set(ctx.pid, { mtimeMs: st.mtimeMs, size: st.size, snapshot: parsed });
      return { state: parsed.state, lastEvent: parsed.lastEvent, model: parsed.model, tokens: parsed.tokens, sessionId };
    } catch {
      return null;
    }
  },
  forget(pid) {
    sessions.delete(pid);
    events.delete(pid);
  },
};
