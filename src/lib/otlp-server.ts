/**
 * Loopback-only OTLP/HTTP receiver: accepts OTLP over http/json or
 * http/protobuf. Claude Code (and any other agent that exports OTLP) pushes
 * metrics and events here; hivemon folds them into the Agents tile. No
 * external collector needed.
 */
import http from 'node:http';
import { decodeLogsRequest, decodeMetricsRequest } from './otlp-protobuf.js';
import { parseLogs, parseMetrics, type EventRecord, type MetricPoint } from './otlp.js';

export const DEFAULT_OTLP_PORT = 4318;

export interface OtlpHandlers {
  onMetrics(points: MetricPoint[]): void;
  onEvents(events: EventRecord[]): void;
}

const MAX_BODY = 8 * 1024 * 1024; // OTLP batches can be large; cap for safety

/** Start the receiver on 127.0.0.1. Resolves with the port actually bound
 *  (0 picks a free port), or rejects if the port is taken. */
export function startOtlpServer(handlers: OtlpHandlers, port = DEFAULT_OTLP_PORT): Promise<http.Server & { port: number }> {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || (path !== '/v1/metrics' && path !== '/v1/logs')) {
      res.writeHead(404).end();
      return;
    }
    const type = req.headers['content-type'] ?? '';
    const protobuf = type.includes('x-protobuf');
    if (!type.includes('json') && !protobuf) {
      // other exporters land here too — tell them what we accept
      res.writeHead(415, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'hivemon accepts OTLP http/json and http/protobuf: set OTEL_EXPORTER_OTLP_PROTOCOL=http/json or http/protobuf' }));
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        res.writeHead(413).end();
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      try {
        const raw = Buffer.concat(chunks);
        const body: unknown = protobuf
          ? (path === '/v1/metrics' ? decodeMetricsRequest(raw) : decodeLogsRequest(raw))
          : JSON.parse(raw.toString('utf8'));
        if (path === '/v1/metrics') handlers.onMetrics(parseMetrics(body));
        else handlers.onEvents(parseLogs(body));
        // Success: JSON gets an empty partial-success body; protobuf gets an
        // empty one.
        res.writeHead(200, { 'content-type': protobuf ? 'application/x-protobuf' : 'application/json' });
        res.end(protobuf ? '' : '{}');
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: protobuf ? 'invalid OTLP protobuf' : 'invalid OTLP JSON' }));
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const bound = typeof addr === 'object' && addr ? addr.port : port;
      resolve(Object.assign(server, { port: bound }));
    });
  });
}
