import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSignal, parseTargets, planOrder, limits } from '../dist/index.js';

const now = Date.now();
const signal = {
  signalId: 's1',
  timestamp: now,
  symbol: 'BTC/USDT',
  side: 'buy',
  price: '10',
  quantity: '2',
};
const market = {
  instrument: 'BTCUSDT',
  last: '10',
  tick: '0.05',
  lot: '0.3',
  unit: '1',
  minSize: '0.1',
  minNotional: '1',
  asks: [['10.011', '100']],
  bids: [['10', '100']],
};
function plan(
  scale,
  overrides = {},
  book = market,
  source = signal,
  usage = { total: '0', open: 0 },
) {
  return planOrder(
    parseSignal(source),
    parseTargets('binance:spot:' + scale)[0],
    book,
    limits(overrides),
    usage,
    now,
  );
}
test('integer multiples of tick and lot across sizing modes', () => {
  for (const scale of ['fixed=20', 'qty=1', 'notional=1', 'percent=20']) {
    const order = plan(scale);
    assert.equal(order.price, '10.05');
    assert.equal(order.size, '1.8');
    assert.equal(order.notional, '18.09');
  }
});
test('depth, slippage, minimums, age, open and total caps fail closed', () => {
  for (const args of [
    ['qty=100'],
    ['qty=1', { maxSlippageBps: '1' }],
    ['qty=1', {}, { ...market, asks: [['10', '0.1']] }],
    ['fixed=0.1'],
    ['qty=1', {}, market, { ...signal, timestamp: now - 60001 }],
    ['qty=1', {}, market, signal, { open: 10, total: '0' }],
    ['qty=1', {}, market, signal, { open: 0, total: '499' }],
  ])
    assert.throws(() => plan(...args));
  for (const cap of [
    { maxNotionalUsd: '10001' },
    { maxTotalNotionalUsd: '50001' },
    { maxOpenOrders: 51 },
    { maxSlippageBps: '501' },
  ])
    assert.throws(() => limits(cap));
});
test('reject unknown keys and malformed normalized signals', () => {
  for (const partial of [
    { extra: 1 },
    { quantity: 2 },
    { quantity: 'Infinity' },
    { timestamp: null },
    { symbol: 'BTC/EUR' },
    { signalId: 'a:b' },
    { side: 'SELL' },
  ])
    assert.throws(() => parseSignal({ ...signal, ...partial }));
});
test('source notional and quantity multipliers diverge when the target price changes', () => {
  const book = { ...market, lot: '0.01', tick: '0.01', asks: [['5', '50']] };
  assert.equal(plan('qty=0.5', {}, book).size, '1');
  assert.equal(plan('notional=0.5', {}, book).size, '2');
});
test('sell walks sorted depth and rounds the worst limit downward', () => {
  const book = {
    ...market,
    tick: '0.01',
    lot: '0.1',
    bids: [
      ['9.983', '2'],
      ['10', '1'],
    ],
  };
  const result = plan('qty=1', {}, book, { ...signal, side: 'sell' });
  assert.equal(result.price, '9.98');
  assert.equal(result.estimatedAveragePrice, '9.9915');
  assert.equal(result.slippageBps, '20');
  assert.equal(result.notional, '20');
  assert.throws(
    () => plan('qty=1', { maxSlippageBps: '10' }, book, { ...signal, side: 'sell', price: '9' }),
    /Slippage/,
  );
});
test('sub-cent decimal ticks and minimum notionals are exact at the cap boundary', () => {
  const book = {
    ...market,
    tick: '0.000000000000000001',
    lot: '1',
    asks: [['1.000000000000000001', '1']],
    minSize: '1',
    minNotional: '1',
  };
  const source = { ...signal, quantity: '1', price: '1.000000000000000001' };
  assert.equal(
    plan('qty=1', { maxNotionalUsd: source.price }, book, source).notional,
    source.price,
  );
  assert.throws(() => plan('qty=1', { maxNotionalUsd: '1' }, book, source), /notional cap/);
  assert.throws(
    () => plan('qty=1', {}, { ...book, minNotional: '1.000000000000000002' }, source),
    /minimum notional/,
  );
});
test('target parser rejects ambiguous and duplicate targets', () => {
  for (const s of [
    'binance:inverse',
    'unknown:spot',
    'gateio:spot:fixed=0',
    'okx:linear:percent=101',
    'kraken:spot,kraken:spot:qty=2',
  ])
    assert.throws(() => parseTargets(s));
});
test('a rounded buy entering a higher price band uses the new increment', () => {
  const book = {
    ...market,
    tick: '0.01',
    tickBands: [{ above: '10.01', tick: '0.05' }],
    asks: [['10.001', '50']],
  };
  assert.equal(plan('qty=1', {}, book).price, '10.05');
});
