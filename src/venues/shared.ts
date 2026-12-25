import { D, check, type Level, type Order, type Snapshot } from '../model.js';

export interface Venue {
  snapshot(base: string, quote: string): Promise<Snapshot>;
  place(order: Order): Promise<string>;
  isTerminal?(order: Order, id: string): Promise<boolean>;
  cancel(order: Order, id: string): Promise<void | true>;
}
export interface Options {
  baseUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  apiPassphrase?: string;
  accountId?: string;
  privateKey?: string;
}
export function dec(value: unknown): string {
  check(
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))) ||
      (typeof value === 'string' && value.length > 0 && value.length < 100),
    'Invalid exchange decimal',
  );
  const n = new D(value);
  check(n.isFinite() && Math.abs(n.e) <= 40, 'Invalid exchange decimal');
  return n.toFixed();
}
export function step(precision: unknown): string {
  const digits = Number(precision);
  check(
    precision != null && Number.isInteger(digits) && digits >= 0 && digits <= 24,
    'Invalid instrument precision',
  );
  return new D(10).pow(-digits).toFixed();
}
export function numberField(value: string): number {
  const n = Number(value);
  check(
    Number.isFinite(n) &&
      new D(String(n)).eq(value) &&
      (!Number.isInteger(n) || Number.isSafeInteger(n)),
    'SDK number outside exact range',
  );
  return n;
}
export function orderId(value: unknown): string {
  check(
    typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value)),
    'Missing or unsafe exchange order ID',
  );
  check(/^[A-Za-z0-9._-]{1,128}$/.test(String(value)), 'Invalid exchange order ID');
  return String(value);
}
export function confirmed(value: unknown): asserts value {
  check(value, 'Exchange did not confirm request');
}
export function listed<T>(value: T | undefined | null): T {
  check(value, 'Instrument unavailable');
  return value;
}
type Rows = readonly (readonly unknown[])[];
export function snapshot(
  instrument: string,
  last: unknown,
  book: { bids: Rows; asks: Rows },
  tick: unknown,
  lot: unknown,
  minSize: unknown,
  minNotional: unknown,
  unit: unknown = '1',
): Snapshot {
  const levels = (rows: Rows): Level[] => rows.map(([p, q]) => [dec(p), dec(q)]);
  return {
    instrument,
    last: dec(last),
    bids: levels(book.bids),
    asks: levels(book.asks),
    tick: dec(tick),
    lot: dec(lot),
    unit: dec(unit),
    minSize: dec(minSize),
    minNotional: dec(minNotional),
  };
}
