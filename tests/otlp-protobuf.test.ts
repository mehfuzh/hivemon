import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { decodeMetricsRequest, decodeLogsRequest } from '../src/lib/otlp-protobuf.js';
import { parseMetrics, parseLogs } from '../src/lib/otlp.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

// ---------------------------------------------------------------- encoding
// Minimal protobuf *encoder* so tests can build real wire bytes.

class W {
  chunks: Buffer[] = [];
  get buf(): Buffer {
    return Buffer.concat(this.chunks);
  }
  /** field key: (fieldNumber << 3) | wireType */
  static key(field: number, wire: number): bigint {
    return BigInt((field << 3) | wire);
  }
  varint(v: bigint): this {
    // negative int64 values are encoded as 64-bit two's complement
    let x = BigInt.asUintN(64, v);
    for (;;) {
      const b = Number(x & 0x7fn);
      x >>= 7n;
      if (x === 0n) {
        this.chunks.push(Buffer.from([b]));
        return this;
      }
      this.chunks.push(Buffer.from([b | 0x80]));
    }
  }
  /** varint field */
  vfield(field: number, v: bigint): this {
    return this.varint(W.key(field, 0)).varint(v);
  }
  /** length-delimited field */
  lfield(field: number, data: Buffer | W): this {
    const buf = data instanceof W ? data.buf : data;
    return this.varint(W.key(field, 2)).varint(BigInt(buf.length)).push(buf);
  }
  /** fixed64 field from a BigInt (nanoseconds etc.) */
  f64(field: number, v: bigint): this {
    const b = Buffer.alloc(8);
    for (let i = 0; i < 8; i++) b[i] = Number((v >> BigInt(8 * i)) & 0xffn);
    return this.varint(W.key(field, 1)).push(b);
  }
  /** fixed32 field (LogRecord.flags etc.) */
  f32(field: number, v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v, 0);
    return this.varint(W.key(field, 5)).push(b);
  }
  /** embedded message field with a writer callback */
  msg(field: number, fn: (w: W) => void): this {
    const inner = new W();
    fn(inner);
    return this.lfield(field, inner);
  }
  push(b: Buffer): this {
    this.chunks.push(b);
    return this;
  }
}

const str = (s: string): Buffer => Buffer.from(s, 'utf8');

/** KeyValue with an AnyValue string payload, written at `field` */
function strAttr(w: W, field: number, key: string, value: string): void {
  w.msg(field, (kv) => {
    kv.lfield(1, str(key));
    kv.msg(2, (av) => av.lfield(1, str(value)));
  });
}

/** KeyValue with an AnyValue int payload (varint), written at `field` */
function intAttr(w: W, field: number, key: string, value: bigint): void {
  w.msg(field, (kv) => {
    kv.lfield(1, str(key));
    kv.msg(2, (av) => av.vfield(3, value));
  });
}

// ------------------------------------------------------- real-bytes fixtures

test('decodes a real docent Rust-SDK logs request (fixture)', () => {
  const body = readFileSync(join(fixturesDir, 'docent-logs.pb'));
  const events = parseLogs(decodeLogsRequest(body), 0);
  const state = events.filter((e) => e.name === 'docent.agent_state');
  assert.equal(state.length, 5);
  for (const e of state) assert.equal(e.attrs['session.id'], 'cli-1797478149737686000-39480');
  assert.equal(state[0].attrs['state'], 'working');
  assert.equal(state[0].attrs['reason'], 'thinking');
  assert.ok(state[0].timeMs > 0);
});

test('decodes a real docent Rust-SDK metrics request (fixture)', () => {
  const body = readFileSync(join(fixturesDir, 'docent-metrics.pb'));
  const points = parseMetrics(decodeMetricsRequest(body));
  const usage = points.filter((p) => p.name === 'docent.token.usage');
  assert.equal(usage.length, 2);
  assert.equal(usage.find((p) => p.attrs['type'] === 'input')?.value, 3455);
  assert.equal(usage.find((p) => p.attrs['type'] === 'output')?.value, 3);
  for (const p of points) assert.equal(p.attrs['session.id'], 'cli-1797478149737686000-39480');
});

// ---------------------------------------------------------------- metrics

test('decodes a protobuf metrics request into a parseMetrics-compatible shape', () => {
  const startTime = 1_700_000_000_000_000_000n;
  const time = 1_700_000_001_234_567_890n;
  const dbl = (v: number): Buffer => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v, 0);
    return b;
  };

  // ExportMetricsServiceRequest { resourceMetrics { resource { attributes },
  //   scopeMetrics { metrics { name, sum { dataPoints { ... }, temporality } } } } }
  const body = new W()
    .msg(1, (rm) => {
      rm.msg(1, (res) => {
        strAttr(res, 1, 'service.name', 'claude-code');
      });
      rm.msg(2, (sm) => {
        sm.msg(2, (m) => {
          m.lfield(1, str('claude_code.token.usage'));
          m.msg(7, (sum) => {
            sum.vfield(2, 2n); // CUMULATIVE
            sum.vfield(3, 1n); // isMonotonic
            sum.msg(1, (p) => {
              strAttr(p, 7, 'session.id', 'abc123');
              p.f64(2, startTime);
              p.f64(3, time);
              p.varint(W.key(4, 1)).push(dbl(42.5)); // asDouble = 42.5
            });
          });
        });
      });
    }).buf;

  const points = parseMetrics(decodeMetricsRequest(body));
  assert.equal(points.length, 1);
  assert.equal(points[0].name, 'claude_code.token.usage');
  assert.equal(points[0].value, 42.5);
  assert.equal(points[0].cumulative, true);
  assert.deepEqual(points[0].attrs, { 'service.name': 'claude-code', 'session.id': 'abc123' });
});

test('decodes asInt (sfixed64) including negative two\'s-complement values', () => {
  const body = new W()
    .msg(1, (rm) => {
      rm.msg(2, (sm) => {
        sm.msg(2, (m) => {
          m.lfield(1, str('queue.size'));
          m.msg(5, (gauge) => {
            // gauge.dataPoints = 1
            gauge.msg(1, (p) => {
              p.f64(6, 18446744073709551615n); // -1 as two's-complement 64-bit
            });
          });
        });
      });
    }).buf;

  const points = parseMetrics(decodeMetricsRequest(body));
  assert.equal(points.length, 1);
  assert.equal(points[0].name, 'queue.size');
  assert.equal(points[0].value, -1);
  assert.equal(points[0].cumulative, false); // gauge, no sum
});

test('decodes negative AnyValue intValue (10-byte varint)', () => {
  const body = new W()
    .msg(1, (rm) => {
      rm.msg(2, (sm) => {
        sm.msg(2, (m) => {
          m.lfield(1, str('docent.tokens'));
          m.msg(5, (gauge) => {
            gauge.msg(1, (p) => {
              intAttr(p, 7, 'delta', -123n); // negative: two's-complement 10-byte varint
            });
          });
        });
      });
    }).buf;

  const points = parseMetrics(decodeMetricsRequest(body));
  assert.equal(points.length, 1);
  assert.equal(points[0].attrs['delta'], '-123');
});

test('skips unknown varint, length-delimited, fixed32 and fixed64 fields', () => {
  const body = new W()
    .msg(1, (rm) => {
      rm.vfield(99, 5n); // unknown varint field — must be skipped
      rm.f64(98, 123n); // unknown fixed64 field
      rm.f32(97, 7); // unknown fixed32 field
      rm.msg(2, (sm) => {
        sm.lfield(99, str('unknown bytes')); // unknown length-delimited field
        sm.msg(2, (m) => {
          m.lfield(1, str('http.requests'));
          m.msg(5, (gauge) => {
            gauge.msg(1, (p) => {
              strAttr(p, 7, 'status', 'ok');
              strAttr(p, 7, 'count.extra', 'ignored');
            });
          });
        });
      });
    }).buf;

  const points = parseMetrics(decodeMetricsRequest(body));
  assert.equal(points.length, 1);
  assert.deepEqual(points[0].attrs, { status: 'ok', 'count.extra': 'ignored' });
});

// ---------------------------------------------------------------- logs

test('decodes a protobuf logs request into a parseLogs-compatible shape', () => {
  const time = 1_700_000_009_876_543_210n;

  const body = new W()
    .msg(1, (rl) => {
      rl.msg(1, (res) => {
        strAttr(res, 1, 'service.name', 'claude-code');
      });
      rl.msg(2, (sl) => {
        sl.msg(2, (rec) => {
          rec.f64(1, time);
          rec.msg(5, (av) => av.lfield(1, str('claude_code.user_prompt'))); // body
          strAttr(rec, 6, 'event.name', 'user_prompt');
          strAttr(rec, 6, 'session.id', 's1');
        });
      });
    }).buf;

  const events = parseLogs(decodeLogsRequest(body), 1_700_000_010_000);
  assert.equal(events.length, 1);
  assert.equal(events[0].name, 'claude_code.user_prompt');
  assert.ok(Math.abs(events[0].timeMs - 1_700_000_009_876.54321) < 0.001);
  assert.deepEqual(events[0].attrs, {
    'service.name': 'claude-code',
    'event.name': 'user_prompt',
    'session.id': 's1',
  });
});

test('skips LogRecord.flags (unknown fixed32) without breaking decoding', () => {
  const time = 1_700_000_009_876_543_210n;
  const body = new W()
    .msg(1, (rl) => {
      rl.msg(2, (sl) => {
        sl.msg(2, (rec) => {
          rec.f64(1, time);
          rec.f32(8, 0x00000002); // flags (fixed32) — TRACE_FLAG sampled, must be skipped
          rec.msg(5, (av) => av.lfield(1, str('docent.agent_state')));
          strAttr(rec, 6, 'event.name', 'agent_state');
          strAttr(rec, 6, 'session.id', 's1');
          strAttr(rec, 6, 'state', 'working');
        });
      });
    }).buf;

  const events = parseLogs(decodeLogsRequest(body), 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].name, 'docent.agent_state');
  assert.equal(events[0].attrs['state'], 'working');
});

test('empty body decodes to empty shapes that parse to []', () => {
  assert.deepEqual(parseMetrics(decodeMetricsRequest(Buffer.alloc(0))), []);
  assert.deepEqual(parseLogs(decodeLogsRequest(Buffer.alloc(0)), 0), []);
});

test('truncated messages throw', () => {
  // length-delimited field claiming 10 bytes but body ends immediately
  const bad = Buffer.from([0x0a, 0x0a]);
  assert.throws(() => decodeMetricsRequest(bad));
});
