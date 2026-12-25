import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { check, InputError, parseSignal } from './model.js';
import { type Outcome, safeMessage } from './executor.js';

export const bodyLimit = 65536;
const replayMs = 60000;
type Handle = (signal: ReturnType<typeof parseSignal>, id: string) => Promise<Outcome[]>;
function authenticated(req: IncomingMessage, body: Buffer, secret: string, now: number) {
  const ts = req.headers['x-signal-timestamp'];
  if (typeof ts !== 'string' || !/^\d{13}$/.test(ts) || Math.abs(now - Number(ts)) > replayMs)
    return false;
  const signature = req.headers['x-signal-signature'];
  if (signature !== undefined) {
    if (typeof signature !== 'string' || !/^[\da-f]{64}$/i.test(signature)) return false;
    return timingSafeEqual(
      Buffer.from(signature, 'hex'),
      createHmac('sha256', secret)
        .update(ts + '.')
        .update(body)
        .digest(),
    );
  }
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(header.slice(7)), hash(secret));
}
function reply(res: ServerResponse, status: number, body: unknown) {
  res
    .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body) + '\n');
}
export function webhook(secret: string, handle: Handle) {
  check(typeof secret === 'string' && secret.trim().length > 0, 'Missing SIGNAL_MIRROR_SECRET');
  let active = 0;
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      if (req.url !== '/signals' || req.method !== 'POST')
        return reply(res, 404, { error: 'Use POST /signals' });
      if (active >= 16) return reply(res, 429, { error: 'Receiver busy' });
      active++;
      try {
        if (Number(req.headers['content-length']) > bodyLimit)
          return reply(res, 413, { error: 'Body too large' });
        let bytes = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          bytes += chunk.length;
          if (bytes > bodyLimit) {
            res.setHeader('connection', 'close');
            req.resume();
            return reply(res, 413, { error: 'Body too large' });
          }
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks, bytes);
        if (!authenticated(req, body, secret, Date.now()))
          return reply(res, 401, { error: 'Authentication failed' });
        let obj: unknown;
        try {
          obj = JSON.parse(body.toString('utf8'));
        } catch {
          throw new InputError('Invalid JSON');
        }
        const signal = parseSignal(obj);
        const key = req.headers['idempotency-key'] ?? signal.signalId;
        check(
          typeof key === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(key),
          'Invalid idempotency key',
        );
        const results = await handle(signal, key);
        reply(res, results.some((r) => r.status === 'failed') ? 422 : 200, { results });
      } catch (e) {
        reply(
          res,
          e instanceof InputError ? (e.message === 'Idempotency key conflict' ? 409 : 400) : 500,
          { error: safeMessage(e) },
        );
      } finally {
        active--;
      }
    },
  );
  server.maxConnections = 64;
  return server;
}
