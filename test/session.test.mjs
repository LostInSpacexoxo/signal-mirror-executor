import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Session } from '../dist/executor.js';
import { status } from '../dist/index.js';

const market = {
  instrument: 'BTCUSDT',
  last: '10',
  tick: '0.01',
  lot: '0.1',
  unit: '1',
  minSize: '0.1',
  minNotional: '1',
  bids: [['10', '50']],
  asks: [['10', '50']],
};
export function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mirror-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = join(dir, 'journal'),
    calls = [];
  const settings = { journal, targets: 'binance:spot:fixed=20' };
  const factory = (_x, _m, signed) => ({
    snapshot: async () => {
      assert.equal(signed, false);
      calls.push('quote');
      return market;
    },
    place: async () => {
      assert.equal(signed, true);
      calls.push('place');
      return '731';
    },
    cancel: async (_o, id) => {
      assert.equal(signed, true);
      assert.equal(id, '731');
      calls.push('cancel');
    },
  });
  const signal = {
    signalId: 'one',
    timestamp: Date.now(),
    side: 'buy',
    symbol: 'BTC/USDT',
    price: '10',
    quantity: '2',
  };
  return { settings, calls, factory, signal };
}
function ephemeralKeys(t) {
  for (const name of ['BINANCE_API_KEY', 'BINANCE_API_SECRET']) {
    const old = process.env[name];
    process.env[name] = randomUUID();
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
  }
}
test('dry default, exclusive writer, serialized concurrent dedup and resume', async (t) => {
  const { settings, calls, factory, signal } = setup(t);
  const a = new Session(settings, 'run', factory);
  assert.throws(() => new Session(settings, 'run', factory), /lock/);
  const results = await Promise.all([a.execute(signal), a.execute(signal)]);
  assert.deepEqual(
    results.map((r) => r[0].status),
    ['simulated', 'skipped'],
  );
  await a.close();
  const b = new Session(settings, 'run', factory);
  assert.equal((await b.execute(signal))[0].status, 'skipped');
  await b.close();
  assert.deepEqual(calls, ['quote']);
  assert.deepEqual(status(settings.journal), {
    completed: 1,
    skipped: 2,
    failed: 0,
    openOrders: 0,
    pending: 0,
    simulated: 1,
  });
});
test('simulation never consumes live key, account-bound cancel uses recorded ID only', async (t) => {
  ephemeralKeys(t);
  const { settings, calls, factory, signal } = setup(t);
  const dry = new Session(settings, 'run', factory);
  await dry.execute(signal);
  await dry.close();
  const live = { ...settings, live: true, confirmLive: true };
  const run = new Session(live, 'run', factory);
  assert.equal((await run.execute(signal))[0].status, 'placed');
  await run.close();
  const preview = new Session(settings, 'cancel', factory);
  assert.equal((await preview.cancel())[0].status, 'would-cancel');
  await preview.close();
  const original = process.env.BINANCE_API_KEY;
  process.env.BINANCE_API_KEY = randomUUID();
  const wrong = new Session(live, 'cancel', factory);
  await assert.rejects(wrong.cancel(), /different credentials/);
  await wrong.close();
  process.env.BINANCE_API_KEY = original;
  const cancel = new Session(live, 'cancel', factory);
  assert.equal((await cancel.cancel())[0].id, '731');
  assert.deepEqual(await cancel.cancel(), []);
  await cancel.close();
  assert.deepEqual(calls, ['quote', 'quote', 'place', 'cancel']);
  assert.equal(status(settings.journal).openOrders, 0);
  assert.ok(!readFileSync(settings.journal, 'utf8').includes(original));
});
test('unconfirmed submission retains notional and open slot across restart', async (t) => {
  ephemeralKeys(t);
  const { settings, calls, factory, signal } = setup(t);
  const live = { ...settings, live: true, confirmLive: true, caps: { maxOpenOrders: 1 } };
  let a = new Session(live, 'run', (...args) => ({
    ...factory(...args),
    place: async () => {
      throw new Error(process.env.BINANCE_API_SECRET);
    },
  }));
  assert.equal((await a.execute(signal))[0].status, 'failed');
  await a.close();
  a = new Session(live, 'run', factory);
  assert.equal((await a.execute(signal))[0].reason, 'Unresolved submission');
  assert.match((await a.execute({ ...signal, signalId: 'two' }))[0].reason, /Open order cap/);
  await a.close();
  assert.equal(status(settings.journal).pending, 1);
  assert.deepEqual(calls, ['quote', 'quote']);
  assert.ok(!readFileSync(settings.journal, 'utf8').includes(process.env.BINANCE_API_SECRET));
});
test('checksum, truncation and reordered entries fail closed and release lock', async (t) => {
  const { settings, factory, signal } = setup(t);
  const run = new Session(settings, 'run', factory);
  await run.execute(signal);
  await run.execute(signal);
  await run.close();
  const raw = readFileSync(settings.journal, 'utf8');
  for (const bad of [
    raw.replace('simulated', 'placed'),
    raw.slice(0, -1),
    raw.trimEnd().split('\n').reverse().join('\n') + '\n',
  ]) {
    writeFileSync(settings.journal, bad);
    assert.throws(() => new Session(settings, 'run', factory), /checksum|tail/);
  }
  writeFileSync(settings.journal, raw);
  await new Session(settings, 'run', factory).close();
});
test('live switches are paired, missing credentials fail before journal or I/O', (t) => {
  const { settings, factory } = setup(t);
  for (const pair of [{ live: true }, { confirmLive: true }])
    assert.throws(() => new Session({ ...settings, ...pair }, 'run', factory), /together/);
  const old = process.env.BINANCE_API_KEY;
  delete process.env.BINANCE_API_KEY;
  try {
    assert.throws(
      () => new Session({ ...settings, live: true, confirmLive: true }, 'run', factory),
      /Missing BINANCE_API_KEY/,
    );
  } finally {
    if (old !== undefined) process.env.BINANCE_API_KEY = old;
  }
});
test('live capacity is released only after a journaled order is confirmed terminal', async (t) => {
  ephemeralKeys(t);
  const { settings, signal, factory } = setup(t);
  const live = { ...settings, live: true, confirmLive: true, caps: { maxOpenOrders: 1 } };
  let terminal = false;
  const make = (...args) => ({
    ...factory(...args),
    isTerminal: async (_o, id) => {
      assert.equal(id, '731');
      return terminal;
    },
  });
  const first = new Session(live, 'run', make);
  await first.execute(signal);
  await first.close();
  const cancel = new Session(live, 'cancel', make);
  assert.equal((await cancel.cancel())[0].status, 'failed');
  await cancel.close();
  const second = new Session(live, 'run', make);
  const next = { ...signal, signalId: 'two' };
  assert.equal((await second.execute(next))[0].status, 'failed');
  terminal = true;
  assert.equal((await second.execute(next))[0].status, 'placed');
  await second.close();
  assert.equal(status(settings.journal).openOrders, 1);
});
test('signal expiring during reservation releases the unsent order budget', async (t) => {
  ephemeralKeys(t);
  const { settings, signal, factory, calls } = setup(t);
  const live = {
    ...settings,
    live: true,
    confirmLive: true,
    caps: { maxSignalAgeMs: 100, maxOpenOrders: 1 },
  };
  let clock = signal.timestamp;
  t.mock.method(Date, 'now', () => clock);
  const run = new Session(live, 'run', (...args) => {
    if (args[2]) clock += 101;
    return factory(...args);
  });
  assert.equal((await run.execute(signal))[0].status, 'failed');
  assert.equal(status(settings.journal).pending, 0);
  assert.equal((await run.execute({ ...signal, timestamp: clock }))[0].status, 'placed');
  assert.equal(calls.filter((v) => v === 'place').length, 1);
  await run.close();
});
