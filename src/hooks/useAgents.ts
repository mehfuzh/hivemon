import { useEffect, useRef, useState } from 'react';
import si from 'systeminformation';
import {
  applyEvents, applyMetrics, applySnapshot, discoverAgents, procKind, sortSessions, tickStates,
  type AgentSession,
} from '../lib/agents.js';
import { agentExportsTelemetry } from '../lib/agent-env.js';
import { COLLECTORS } from '../lib/collectors/index.js';
import { DEFAULT_OTLP_PORT, startOtlpServer } from '../lib/otlp-server.js';
import { otlpPort } from '../lib/config.js';

export interface AgentsData {
  sessions: AgentSession[];
  /** port the OTLP receiver is listening on (for the setup hint) */
  port: number;
  /** receiver failed to start (e.g. port taken by a real collector) */
  error: string | null;
}

/** Own the OTLP receiver and re-derive session states every second, so
 *  idle/done timeouts fire even between the agent's export batches. */
export function useAgents(paused = false): AgentsData {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [port, setPort] = useState(DEFAULT_OTLP_PORT);
  const [error, setError] = useState<string | null>(null);
  const store = useRef(new Map<string, AgentSession>());
  const cumulative = useRef(new Map<string, number>());
  const seenPids = useRef(new Set<number>());
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let server: Awaited<ReturnType<typeof startOtlpServer>> | null = null;
    let stopped = false;
    const wanted = otlpPort();

    void startOtlpServer(
      {
        onMetrics: (points) => {
          if (pausedRef.current) return;
          applyMetrics(store.current, points, cumulative.current);
          setSessions(sortSessions(store.current));
        },
        onEvents: (events) => {
          if (pausedRef.current) return;
          applyEvents(store.current, events);
          setSessions(sortSessions(store.current));
        },
      },
      wanted
    ).then((s) => {
      if (stopped) { s.close(); return; }
      server = s;
      setPort(s.port);
    }).catch((e: Error) => {
      if (!stopped) setError(`OTLP receiver off (${e.message}) — port ${wanted} in use?`);
    });

    const id = setInterval(() => {
      if (pausedRef.current) return;
      tickStates(store.current);
      setSessions(sortSessions(store.current));
    }, 1000);

    // proactively find running agents, even idle ones with no telemetry;
    // ones that do export are left to their telemetry row (no duplicate)
    const scan = async () => {
      try {
        const data = await si.processes();
        if (stopped || pausedRef.current) return;
        const procs = data.list.map((p) => ({
          pid: p.pid, parentPid: p.parentPid,
          name: p.name, command: p.command, params: p.params, path: p.path,
          exportsTelemetry: false,
        }));
        // only telemetry that reaches our receiver gets its own row; with the
        // receiver down, every agent keeps its discovered pid row
        const receiverPort = server?.port;
        await Promise.all(procs.map(async (p) => {
          const kind = procKind(p);
          if (kind && receiverPort != null) {
            p.exportsTelemetry = await agentExportsTelemetry(p.pid, receiverPort, kind);
          }
        }));
        if (stopped || pausedRef.current) return;
        discoverAgents(store.current, procs);
        // Each kind's collector reads the agent's own local data (opencode's
        // status server, claude's JSONL transcripts) so rows show real
        // activity without telemetry. Kinds with no collector, and
        // unreachable sources, stay as discovery made them.
        const now = Date.now();
        await Promise.all(procs.map(async (p) => {
          const kind = procKind(p);
          const collector = kind ? COLLECTORS[kind] : null;
          if (!collector) return;
          if (!store.current.has(`pid:${p.pid}`)) return; // helper / telemetry row / gone
          const snap = await collector.snapshot({
            pid: p.pid,
            command: `${p.command ?? ''} ${p.params ?? ''}`,
            env: process.env,
            now,
          });
          if (snap && !stopped && !pausedRef.current) {
            applySnapshot(store.current, p.pid, snap, now);
          }
        }));
        const live = new Set(procs.map((p) => p.pid));
        for (const pid of seenPids.current) {
          if (!live.has(pid)) {
            for (const c of Object.values(COLLECTORS)) c?.forget(pid);
          }
        }
        seenPids.current = live;
        if (stopped || pausedRef.current) return;
        setSessions(sortSessions(store.current));
      } catch { /* scan is best-effort */ }
    };
    scan();
    const scanId = setInterval(scan, 5000);

    return () => {
      stopped = true;
      clearInterval(id);
      clearInterval(scanId);
      server?.close();
    };
  }, []);

  return { sessions, port, error };
}
