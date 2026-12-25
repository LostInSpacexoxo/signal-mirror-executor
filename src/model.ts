import { Decimal } from 'decimal.js';

export const D = Decimal.clone({ precision: 100 });
export class InputError extends Error {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message);
}
export const exchanges = [
  'gateio',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = 'spot' | 'linear';
export type Side = 'buy' | 'sell';
export interface Signal {
  signalId: string;
  timestamp: number;
  symbol: string;
  side: Side;
  price: string;
  quantity: string;
  type?: 'fill' | 'order';
}
export function amount(v: unknown, label: string, zero = false): Decimal {
  check(typeof v === 'string' && /^\d{1,20}(\.\d{1,24})?$/.test(v), 'Invalid ' + label);
  const d = new D(v);
  check(zero || d.gt(0), 'Invalid ' + label);
  return d;
}
export function parseSignal(v: unknown): Signal {
  check(v && typeof v === 'object' && !Array.isArray(v), 'Expected a signal object');
  const obj = v as Record<string, unknown>;
  check(
    Object.keys(obj).every((k) =>
      ['signalId', 'timestamp', 'symbol', 'side', 'price', 'quantity', 'type'].includes(k),
    ),
    'Unknown signal field',
  );
  check(
    typeof obj.signalId === 'string' && /^[A-Za-z0-9._-]{1,96}$/.test(obj.signalId),
    'Invalid signalId',
  );
  check(
    typeof obj.timestamp === 'number' && Number.isSafeInteger(obj.timestamp) && obj.timestamp > 0,
    'Invalid timestamp',
  );
  check(
    typeof obj.symbol === 'string' && /^[A-Z0-9]{1,16}\/(USD|USDC|USDT)$/.test(obj.symbol),
    'Invalid symbol',
  );
  check(obj.side === 'buy' || obj.side === 'sell', 'Invalid side');
  check(obj.type === undefined || obj.type === 'fill' || obj.type === 'order', 'Invalid type');
  amount(obj.price, 'price');
  amount(obj.quantity, 'quantity');
  return { ...obj } as unknown as Signal;
}
export interface Target {
  exchange: Exchange;
  market: Market;
  mode: 'fixed' | 'qty' | 'notional' | 'percent';
  scale: string;
}
export function parseTargets(raw: string): Target[] {
  const seen = new Set<string>();
  return raw.split(',').map((spec) => {
    const [exchange, market, sizing = 'qty=1', ...extra] = spec.split(':');
    check(
      exchanges.includes(exchange as Exchange) &&
        ['spot', 'linear'].includes(market) &&
        !extra.length,
      'Invalid target',
    );
    const key = exchange + ':' + market;
    check(!seen.has(key), 'Duplicate target');
    seen.add(key);
    const [mode, scale, ...rest] = sizing.split('=');
    check(
      ['fixed', 'qty', 'notional', 'percent'].includes(mode) && !rest.length,
      'Invalid scaling mode',
    );
    const n = amount(scale, 'scale');
    check(mode !== 'percent' || n.lte(100), 'Percentage exceeds 100');
    return { exchange, market, mode, scale } as Target;
  });
}
export interface Limits {
  maxNotionalUsd: string;
  maxTotalNotionalUsd: string;
  maxSlippageBps: string;
  maxOpenOrders: number;
  maxSignalAgeMs: number;
}
export function limits(input: Partial<Limits> = {}): Limits {
  const value = {
    maxNotionalUsd: '100',
    maxTotalNotionalUsd: '500',
    maxSlippageBps: '50',
    maxOpenOrders: 10,
    maxSignalAgeMs: 60000,
    ...input,
  };
  for (const [k, ceiling] of [
    ['maxNotionalUsd', 10000],
    ['maxTotalNotionalUsd', 50000],
    ['maxSlippageBps', 500],
  ] as const)
    check(amount(value[k], k, k === 'maxSlippageBps').lte(ceiling), k + ' exceeds ceiling');
  check(
    Number.isSafeInteger(value.maxOpenOrders) &&
      value.maxOpenOrders > 0 &&
      value.maxOpenOrders <= 50,
    'Invalid maxOpenOrders',
  );
  check(
    Number.isSafeInteger(value.maxSignalAgeMs) && value.maxSignalAgeMs > 0,
    'Invalid maxSignalAgeMs',
  );
  return value;
}
export type Level = readonly [string, string];
export interface Snapshot {
  instrument: string;
  last: string;
  tick: string;
  lot: string;
  unit: string;
  minSize: string;
  minNotional: string;
  bids: Level[];
  asks: Level[];
  /** Hyperliquid price precision depends on the price level. */
  significantDigits?: number;
  tickBands?: { above: string; tick: string }[];
}
export interface Order {
  exchange: Exchange;
  market: Market;
  instrument: string;
  side: Side;
  price: string;
  size: string;
  notional: string;
  slippageBps: string;
  estimatedAveragePrice: string;
}
export function fresh(signal: Signal, cap: Limits, now = Date.now()) {
  check(
    signal.timestamp <= now && now - signal.timestamp <= cap.maxSignalAgeMs,
    'Signal outside age window',
  );
}
export function planOrder(
  signal: Signal,
  target: Target,
  data: Snapshot,
  constraints = limits(),
  usage = { total: '0', open: 0 },
  now = Date.now(),
): Order {
  const cap = limits(constraints);
  fresh(signal, cap, now);
  const sourcePrice = amount(signal.price, 'price'),
    qty = amount(signal.quantity, 'quantity'),
    scale = amount(target.scale, 'scale');
  const unit = amount(data.unit, 'contract size'),
    lot = amount(data.lot, 'lot'),
    tick = amount(data.tick, 'tick');
  amount(data.last, 'ticker');
  const buy = signal.side === 'buy';
  const levels = (buy ? data.asks : data.bids).map(([p, q]) => ({
    price: amount(p, 'book price'),
    size: amount(q, 'book size'),
  }));
  check(levels.length, 'Empty book');
  levels.sort((a, b) => (buy ? a.price.cmp(b.price) : b.price.cmp(a.price)));
  const top = levels[0].price;
  const budget =
    target.mode === 'fixed'
      ? scale
      : target.mode === 'percent'
        ? new D(cap.maxNotionalUsd).times(scale).div(100)
        : sourcePrice.times(qty).times(scale);
  const wanted = target.mode === 'qty' ? qty.times(scale).div(unit) : budget.div(top.times(unit));
  let size = wanted.div(lot).floor().times(lot);
  check(size.gt(0), 'Size rounds to zero');
  let remaining = size,
    worst = top;
  for (const level of levels) {
    worst = level.price;
    remaining = remaining.minus(level.size);
    if (remaining.lte(0)) break;
  }
  check(remaining.lte(0), 'Insufficient book depth');
  const step = data.significantDigits
    ? D.max(tick, D.min(1, new D(10).pow(worst.e - data.significantDigits + 1)))
    : tick;
  const roundLimit = (step: Decimal) =>
    (buy ? worst.div(step).ceil() : worst.div(step).floor()).times(step);
  let price = roundLimit(step);
  const bands = (data.tickBands ?? [])
    .map((b) => ({
      above: amount(b.above, 'tick band', true),
      tick: amount(b.tick, 'tick band increment'),
    }))
    .sort((a, b) => a.above.cmp(b.above));
  for (const band of bands) {
    if (D.max(price, worst).lt(band.above)) break;
    price = roundLimit(band.tick);
  }
  check(price.gt(0), 'Price rounds to zero');
  if (target.mode !== 'qty')
    size = D.min(size, budget.div(D.max(price, top).times(unit)).div(lot).floor().times(lot));
  check(
    price.gt(0) && size.gt(0) && size.gte(amount(data.minSize, 'minimum size', true)),
    'Below minimum size',
  );
  const value = size.times(unit).times(price);
  const exposure = size.times(unit).times(D.max(price, top));
  check(value.gte(amount(data.minNotional, 'minimum notional', true)), 'Below minimum notional');
  check(exposure.lte(cap.maxNotionalUsd), 'Order exceeds notional cap');
  check(exposure.plus(usage.total).lte(cap.maxTotalNotionalUsd), 'Total notional cap exceeded');
  check(usage.open < cap.maxOpenOrders, 'Open order cap exceeded');
  const adverse = buy ? price.minus(sourcePrice) : sourcePrice.minus(price);
  const bookImpact = price.minus(top).abs().div(top);
  const slip = D.max(0, adverse.div(sourcePrice), bookImpact).times(10000);
  check(slip.lte(cap.maxSlippageBps), 'Slippage cap exceeded');
  let cost = new D(0);
  remaining = size;
  for (const level of levels) {
    const taken = D.min(remaining, level.size);
    cost = cost.plus(taken.times(level.price));
    remaining = remaining.minus(taken);
    if (remaining.isZero()) break;
  }
  return {
    estimatedAveragePrice: cost.div(size).toFixed(),
    exchange: target.exchange,
    market: target.market,
    instrument: data.instrument,
    side: signal.side,
    price: price.toFixed(),
    size: size.toFixed(),
    notional: exposure.toFixed(),
    slippageBps: slip.toFixed(),
  };
}
