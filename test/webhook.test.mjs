import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../dist/executor.js';
import { webhook } from '../dist/webhook.js';

test('webhook authenticates exact bytes, bounds body, enforces freshness and persists idempotency', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mirror-http-'));
  const secret = randomUUID(),
    now = Date.now();
  const signal = {
    signalId: 'evt',
    timestamp: now,
    price: '1',
    quantity: '2',
    symbol: 'BTC/USD',
    side: 'buy',
  };
  const body = JSON.stringify(signal),
    ts = String(now);
  let quotes = 0;
  const settings = { journal: join(dir, 'journal'), targets: 'kraken:spot' };
  const factory = () => ({
    snapshot: async () => {
      quotes++;
      return {
        instrument: 'XBTUSD',
        last: '1',
        unit: '1',
        tick: '0.01',
        lot: '0.1',
        minNotional: '1',
        minSize: '0.1',
        asks: [['1', '10']],
        bids: [['1', '10']],
      };
    },
  });
  let session = new Session(settings, 'run', factory);
  const srv = webhook(secret, (s, k) => session.execute(s, k));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(async () => {
    await new Promise((r) => srv.close(r));
    await session.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + srv.address().port + '/signals';
  const mac = (raw, time) =>
    createHmac('sha256', secret)
      .update(time + '.')
      .update(raw)
      .digest('hex');
  const headers = {
    'x-signal-timestamp': ts,
    'x-signal-signature': mac(body, ts),
    'idempotency-key': 'delivery-1',
  };
  const post = (data, headers) => fetch(url, { method: 'POST', headers, body: data });
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await post(body, {})).status, 401);
  assert.equal((await post(body + ' ', headers)).status, 401);
  for (const time of [String(now - 61000), String(now + 65000), 'NaN']) {
    assert.equal(
      (await post(body, { 'x-signal-timestamp': time, 'x-signal-signature': mac(body, time) }))
        .status,
      401,
    );
  }
  assert.equal(
    (await post(body, { 'x-signal-timestamp': ts, authorization: 'Bearer ' + randomUUID() }))
      .status,
    401,
  );
  assert.equal((await post('x'.repeat(65537), headers)).status, 413);
  const chunked = await new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.write('x'.repeat(40000));
    req.end('x'.repeat(30000));
  });
  assert.equal(chunked, 413);
  assert.equal(quotes, 0);
  const responses = await Promise.all([post(body, headers), post(body, headers)]);
  const actions = await Promise.all(
    responses.map(async (r) => {
      assert.equal(r.status, 200);
      return (await r.json()).results[0].status;
    }),
  );
  assert.deepEqual(actions.sort(), ['simulated', 'skipped']);
  await session.close();
  session = new Session(settings, 'run', factory);
  const bearer = {
    'x-signal-timestamp': ts,
    authorization: 'Bearer ' + secret,
    'idempotency-key': 'delivery-1',
  };
  assert.equal((await (await post(body, bearer)).json()).results[0].status, 'skipped');
  assert.equal(
    (await post(JSON.stringify({ ...signal, signalId: 'different' }), bearer)).status,
    409,
  );
  assert.equal(
    (await post(JSON.stringify({ ...signal, apiKey: 'placeholder' }), bearer)).status,
    400,
  );
  assert.equal(quotes, 1);
});
