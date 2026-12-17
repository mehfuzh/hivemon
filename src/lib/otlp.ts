/**
 * Minimal OTLP/JSON decoding — just enough of the OTLP http/json schema
 * (opentelemetry-proto) to read Claude Code's metrics and events.
 * Claude Code supports `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, and
 * http/protobuf is decoded in otlp-protobuf.ts into these same shapes.
 * hivemon needs no protobuf dependency and no external collector.
 */
import { KNOWN_AGENTS, kindForService } from './known-agents.js';

export interface OtlpAttr {
  key: string;
  value?: { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
}

export interface OtlpNumberPoint {
  attributes?: OtlpAttr[];
  startTimeUnixNano?: string;
  timeUnixNano?: string;
  asDouble?: number;
  asInt?: string | number;
}

export interface OtlpMetric {
  name?: string;
  sum?: { dataPoints?: OtlpNumberPoint[]; aggregationTemporality?: number; isMonotonic?: boolean };
  gauge?: { dataPoints?: OtlpNumberPoint[] };
}

export interface OtlpLogRecord {
  timeUnixNano?: string;
  body?: { stringValue?: string };
  attributes?: OtlpAttr[];
}

export interface OtlpResource {
  attributes?: OtlpAttr[];
}

/** A metric datapoint flattened with its resource attributes merged in. */
export interface MetricPoint {
  name: string;
  value: number;
  attrs: Record<string, string>;
  /** true when the exporter reports cumulative sums (hivemon expects delta) */
  cumulative: boolean;
}

/** An event log record flattened the same way. */
export interface EventRecord {
  /** event name, e.g. `claude_code.api_request` */
  name: string;
  /** event time in ms (falls back to ingest time) */
  timeMs: number;
  attrs: Record<string, string>;
}

const attrValue = (v: OtlpAttr['value']): string => {
  if (!v) return '';
  if (v.stringValue != null) return v.stringValue;
  if (v.intValue != null) return String(v.intValue);
  if (v.doubleValue != null) return String(v.doubleValue);
  if (v.boolValue != null) return String(v.boolValue);
  return '';
};

export function attrsToRecord(attrs?: OtlpAttr[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of attrs ?? []) {
    if (a && typeof a.key === 'string') out[a.key] = attrValue(a.value);
  }
  return out;
}

const num = (v: string | number | undefined): number => {
  const n = typeof v === 'string' ? Number(v) : v ?? 0;
  return Number.isFinite(n) ? n : 0;
};

const OTLP_AGGREGATION_CUMULATIVE = 2;

/** event names Claude Code reports bare in `event.name` */
const BARE_EVENTS = new Set(['user_prompt', 'api_request', 'api_error', 'tool_result', 'tool_decision', 'agent_state', 'session_end']);

/** Parse an ExportMetricsServiceRequest body into flat metric points. */
export function parseMetrics(body: unknown): MetricPoint[] {
  const out: MetricPoint[] = [];
  const rms = (body as { resourceMetrics?: unknown[] })?.resourceMetrics;
  if (!Array.isArray(rms)) return out;
  for (const rm of rms) {
    const res = attrsToRecord((rm as { resource?: OtlpResource })?.resource?.attributes);
    const sms = (rm as { scopeMetrics?: unknown[] })?.scopeMetrics;
    if (!Array.isArray(sms)) continue;
    for (const sm of sms) {
      const metrics = (sm as { metrics?: OtlpMetric[] })?.metrics;
      if (!Array.isArray(metrics)) continue;
      for (const m of metrics) {
        if (!m?.name) continue;
        const cumulative = m.sum?.aggregationTemporality === OTLP_AGGREGATION_CUMULATIVE;
        for (const p of m.sum?.dataPoints ?? m.gauge?.dataPoints ?? []) {
          const value = p.asDouble ?? num(p.asInt);
          if (!Number.isFinite(value)) continue;
          out.push({
            name: m.name,
            value,
            attrs: { ...res, ...attrsToRecord(p.attributes) },
            cumulative,
          });
        }
      }
    }
  }
  return out;
}

/** Parse an ExportLogsServiceRequest body into flat event records. */
export function parseLogs(body: unknown, nowMs = Date.now()): EventRecord[] {
  const out: EventRecord[] = [];
  const rls = (body as { resourceLogs?: unknown[] })?.resourceLogs;
  if (!Array.isArray(rls)) return out;
  for (const rl of rls) {
    const res = attrsToRecord((rl as { resource?: OtlpResource })?.resource?.attributes);
    const sls = (rl as { scopeLogs?: unknown[] })?.scopeLogs;
    if (!Array.isArray(sls)) continue;
    for (const sl of sls) {
      const records = (sl as { logRecords?: OtlpLogRecord[] })?.logRecords;
      if (!Array.isArray(records)) continue;
      for (const r of records) {
        const attrs = { ...res, ...attrsToRecord(r?.attributes) };
          // event name: `event.name` may hold the bare name (`user_prompt`)
          // while the body holds the full `claude_code.user_prompt` — prefer
          // the body when it matches, and prefix known bare names.
          const attrName = attrs['event.name'] ?? '';
          const bodyName = r?.body?.stringValue ?? '';
          let name = bodyName && (!attrName || bodyName.endsWith(`.${attrName}`)) ? bodyName : attrName;
          if (name && !name.includes('.') && BARE_EVENTS.has(name)) {
            const prefix = KNOWN_AGENTS[kindForService(attrs['service.name'] ?? '')].telemetry.prefix;
            if (prefix) name = `${prefix}${name}`;
          }
        if (!name) continue;
        const ns = r?.timeUnixNano ? Number(r.timeUnixNano) : NaN;
        out.push({
          name,
          timeMs: Number.isFinite(ns) && ns > 0 ? ns / 1e6 : nowMs,
          attrs,
        });
      }
    }
  }
  return out;
}
