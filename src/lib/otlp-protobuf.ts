/**
 * Minimal OTLP/protobuf decoding — just enough of the opentelemetry-proto
 * wire schema (metrics + logs requests) to match what `otlp.ts` reads from
 * OTLP/JSON. Emits the same JSON-like shapes, so `parseMetrics`/`parseLogs`
 * consume the output unchanged. No protobuf dependency: a hand-rolled reader
 * for the varint / length-delimited / fixed-width wire types.
 *
 * int64/fixed64 (nanosecond timestamps, `asInt`) are emitted as decimal
 * strings. `Number()` of such a string rounds beyond JS's safe-integer
 * range — which is fine here, because the values are only ever used as
 * (coarse) millisecond timestamps or metric values, not round-tripped.
 * Wire-format field numbers from opentelemetry-proto (metrics/v1, logs/v1):
 *   ExportMetricsServiceRequest.resourceMetrics = 1
 *   ResourceMetrics.resource = 1, .scopeMetrics = 2
 *   Resource.attributes = 1
 *   ScopeMetrics.metrics = 2
 *   Metric.name = 1, .gauge = 5, .sum = 7
 *   Gauge.dataPoints = 1; Sum.dataPoints = 1, .aggregationTemporality = 2, .isMonotonic = 3
 *   NumberDataPoint.startTimeUnixNano = 2, .timeUnixNano = 3 (fixed64),
 *     .asDouble = 4 (double), .asInt = 6 (sfixed64), .attributes = 7
 *   ExportLogsServiceRequest.resourceLogs = 1
 *   ResourceLogs.resource = 1, .scopeLogs = 2
 *   ScopeLogs.logRecords = 2
 *   LogRecord.timeUnixNano = 1 (fixed64), .body = 5, .attributes = 6, .flags = 8 (fixed32)
 *   KeyValue.key = 1, .value = 2; AnyValue: string=1, bool=2, int=3, double=4
 */
import type { OtlpAttr, OtlpNumberPoint, OtlpMetric, OtlpLogRecord, OtlpResource } from './otlp.js';

export interface OtlpMetricsRequest {
  resourceMetrics?: Array<{
    resource?: OtlpResource;
    scopeMetrics?: Array<{ metrics?: OtlpMetric[] }>;
  }>;
}

export interface OtlpLogsRequest {
  resourceLogs?: Array<{
    resource?: OtlpResource;
    scopeLogs?: Array<{ logRecords?: OtlpLogRecord[] }>;
  }>;
}

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LEN = 2;
const WIRE_FIXED32 = 5;

/** Interpret a raw 64-bit two's-complement value as a signed decimal string. */
function signed64(v: bigint): string {
  return v >= 1n << 63n ? String(v - (1n << 64n)) : String(v);
}

class Reader {
  pos = 0;
  constructor(readonly buf: Buffer) {}

  get eof(): boolean {
    return this.pos >= this.buf.length;
  }

  /** unsigned varint as BigInt (int64 values exceed Number.MAX_SAFE_INTEGER) */
  varint(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error('truncated varint');
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) throw new Error('varint too long');
    }
  }

  bytes(len: number): Buffer {
    if (len < 0 || this.pos + len > this.buf.length) throw new Error('truncated bytes');
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  string(): string {
    return this.bytes(Number(this.varint())).toString('utf8');
  }

  /** length-delimited submessage, read with its own reader */
  message(): Reader {
    return new Reader(this.bytes(Number(this.varint())));
  }

  fixed64(): bigint {
    return this.bytes(8).readBigUInt64LE(0);
  }

  double(): number {
    return this.bytes(8).readDoubleLE(0);
  }

  tag(): [field: number, wire: number] {
    const key = this.varint();
    return [Number(key >> 3n), Number(key & 7n)];
  }

  /** loop over the remaining fields, calling `read` for each (or skipping) */
  loop(read: (field: number, wire: number, r: Reader) => boolean): void {
    while (!this.eof) {
      const [field, wire] = this.tag();
      if (!read(field, wire, this)) this.skip(wire);
    }
  }

  skip(wire: number): void {
    if (wire === WIRE_VARINT) this.varint();
    else if (wire === WIRE_FIXED64) this.bytes(8);
    else if (wire === WIRE_LEN) this.bytes(Number(this.varint()));
    else if (wire === WIRE_FIXED32) this.bytes(4);
    else throw new Error(`unsupported wire type ${wire}`);
  }
}

function readAnyValue(r: Reader): OtlpAttr['value'] {
  const out: Record<string, string | number | boolean> = {};
  r.loop((field, wire) => {
    if (field === 1 && wire === WIRE_LEN) out.stringValue = r.string();
    else if (field === 2 && wire === WIRE_VARINT) out.boolValue = r.varint() !== 0n;
    else if (field === 3 && wire === WIRE_VARINT) out.intValue = signed64(r.varint());
    else if (field === 4 && wire === WIRE_FIXED64) out.doubleValue = r.double();
    else return false;
    return true;
  });
  return out as OtlpAttr['value'];
}

function readKeyValue(r: Reader): OtlpAttr {
  const out: { key?: string; value?: OtlpAttr['value'] } = {};
  r.loop((field, wire) => {
    if (field === 1 && wire === WIRE_LEN) out.key = r.string();
    else if (field === 2 && wire === WIRE_LEN) out.value = readAnyValue(r.message());
    else return false;
    return true;
  });
  return out as OtlpAttr;
}

/** read the repeated `attributes = 1` field of Resource */
function readResource(r: Reader): OtlpResource {
  const out: OtlpResource = {};
  r.loop((field, wire) => {
    if (field === 1 && wire === WIRE_LEN) (out.attributes ??= []).push(readKeyValue(r.message()));
    else return false;
    return true;
  });
  return out;
}

function readNumberDataPoint(r: Reader): OtlpNumberPoint {
  const out: OtlpNumberPoint = {};
  r.loop((field, wire) => {
    if (field === 2 && wire === WIRE_FIXED64) out.startTimeUnixNano = String(r.fixed64());
    else if (field === 3 && wire === WIRE_FIXED64) out.timeUnixNano = String(r.fixed64());
    else if (field === 4 && wire === WIRE_FIXED64) out.asDouble = r.double();
    else if (field === 6 && wire === WIRE_FIXED64) out.asInt = signed64(r.fixed64());
    else if (field === 7 && wire === WIRE_LEN) (out.attributes ??= []).push(readKeyValue(r.message()));
    else return false;
    return true;
  });
  return out;
}

function readMetric(r: Reader): OtlpMetric {
  const out: OtlpMetric = {};
  r.loop((field, wire) => {
    if (field === 1 && wire === WIRE_LEN) out.name = r.string();
    else if (field === 5 && wire === WIRE_LEN) {
      const g: NonNullable<OtlpMetric['gauge']> = {};
      r.message().loop((gf, gw, gr) => {
        if (gf === 1 && gw === WIRE_LEN) (g.dataPoints ??= []).push(readNumberDataPoint(gr.message()));
        else return false;
        return true;
      });
      out.gauge = g;
    } else if (field === 7 && wire === WIRE_LEN) {
      const s: NonNullable<OtlpMetric['sum']> = {};
      r.message().loop((sf, sw, sr) => {
        if (sf === 1 && sw === WIRE_LEN) (s.dataPoints ??= []).push(readNumberDataPoint(sr.message()));
        else if (sf === 2 && sw === WIRE_VARINT) s.aggregationTemporality = Number(sr.varint());
        else if (sf === 3 && sw === WIRE_VARINT) s.isMonotonic = sr.varint() !== 0n;
        else return false;
        return true;
      });
      out.sum = s;
    } else return false;
    return true;
  });
  return out;
}

function readLogRecord(r: Reader): OtlpLogRecord {
  const out: OtlpLogRecord = {};
  r.loop((field, wire) => {
    if (field === 1 && wire === WIRE_FIXED64) out.timeUnixNano = String(r.fixed64());
    else if (field === 5 && wire === WIRE_LEN) out.body = readAnyValue(r.message()) as { stringValue?: string };
    else if (field === 6 && wire === WIRE_LEN) (out.attributes ??= []).push(readKeyValue(r.message()));
    else return false;
    return true;
  });
  return out;
}

/**
 * Shared shape of ExportMetricsServiceRequest / ExportLogsServiceRequest:
 * one top-level repeated field (1) whose submessage holds a resource (1) and
 * a repeated scope list (2) whose own submessage holds a repeated payload (2).
 */
function readResourceGroups<T>(
  body: Buffer,
  readPayload: (r: Reader) => T,
  payloadKey: 'metrics' | 'logRecords'
): Array<{ resource?: OtlpResource; scopes: Array<Record<string, unknown>> }> {
  const groups: Array<{ resource?: OtlpResource; scopes: Array<Record<string, unknown>> }> = [];
  new Reader(body).loop((field, wire, r) => {
    if (field !== 1 || wire !== WIRE_LEN) return false;
    let resource: OtlpResource | undefined;
    const scopes: Array<Record<string, unknown>> = [];
    r.message().loop((f, w, rr) => {
      if (f === 1 && w === WIRE_LEN) resource = readResource(rr.message());
      else if (f === 2 && w === WIRE_LEN) {
        const payloads: T[] = [];
        rr.message().loop((pf, pw, sr) => {
          if (pf === 2 && pw === WIRE_LEN) payloads.push(readPayload(sr.message()));
          else return false;
          return true;
        });
        scopes.push({ [payloadKey]: payloads });
      } else return false;
      return true;
    });
    groups.push({ resource, scopes });
    return true;
  });
  return groups;
}

/**
 * Decode an ExportMetricsServiceRequest protobuf body into the same
 * JSON-like shape `parseMetrics` reads from OTLP/JSON.
 */
export function decodeMetricsRequest(body: Buffer): OtlpMetricsRequest {
  const out: OtlpMetricsRequest = {};
  for (const g of readResourceGroups(body, readMetric, 'metrics')) {
    (out.resourceMetrics ??= []).push({
      resource: g.resource,
      scopeMetrics: g.scopes as NonNullable<NonNullable<OtlpMetricsRequest['resourceMetrics']>[number]['scopeMetrics']>,
    });
  }
  return out;
}

/**
 * Decode an ExportLogsServiceRequest protobuf body into the same
 * JSON-like shape `parseLogs` reads from OTLP/JSON.
 */
export function decodeLogsRequest(body: Buffer): OtlpLogsRequest {
  const out: OtlpLogsRequest = {};
  for (const g of readResourceGroups(body, readLogRecord, 'logRecords')) {
    (out.resourceLogs ??= []).push({
      resource: g.resource,
      scopeLogs: g.scopes as NonNullable<NonNullable<OtlpLogsRequest['resourceLogs']>[number]['scopeLogs']>,
    });
  }
  return out;
}
