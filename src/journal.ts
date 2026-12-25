import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { check, D, InputError, type Order } from './model.js';

export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
type Mode = 'dry' | 'live';
type Kind =
  | 'intent'
  | 'aborted'
  | 'placed'
  | 'simulated'
  | 'skipped'
  | 'failed'
  | 'cancelled'
  | 'closed'
  | 'request';
type Event = {
  kind: Kind;
  mode: Mode;
  key: string;
  order?: Order;
  id?: string;
  fingerprint?: string;
  account?: string;
};
type Position = {
  order: Order;
  account?: string;
  id?: string;
  state: 'intent' | 'placed' | 'simulated' | 'cancelled';
};

export class Ledger {
  readonly positions = new Map<string, Position>();
  readonly requests = new Map<string, string>();
  private totals = { live: { open: 0, total: new D(0) }, dry: { open: 0, total: new D(0) } };
  private counts = { completed: 0, skipped: 0, failed: 0 };
  private last = '0'.repeat(64);
  private broken = false;
  constructor(private readonly fd?: number) {
    if (fd === undefined) return;
    const buffer = Buffer.alloc(64 * 1024);
    let tail = '';
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) {
      // Records contain only ASCII identifiers, numbers and hashes.
      const lines = (tail + buffer.toString('latin1', 0, n)).split('\n');
      tail = lines.pop()!;
      check(tail.length <= 65536, 'Oversized journal entry');
      for (const line of lines) {
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          throw new InputError('Unreadable journal entry');
        }
        check(
          row?.v === 1 &&
            row.prev === this.last &&
            row.hash === digest(JSON.stringify([1, row.prev, row.event])),
          'Journal checksum mismatch',
        );
        this.apply(row.event);
        this.last = row.hash;
      }
    }
    check(!tail, 'Incomplete journal tail');
  }
  private apply(e: Event) {
    const key = e.mode + ':' + e.key;
    const position = this.positions.get(key);
    switch (e.kind) {
      case 'simulated':
      case 'intent':
        check(!position && e.order, 'Invalid journal reservation');
        this.totals[e.mode].open++;
        this.totals[e.mode].total = this.totals[e.mode].total.plus(e.order.notional);
        this.positions.set(key, { order: { ...e.order }, state: e.kind, account: e.account });
        if (e.kind === 'simulated') this.counts.completed++;
        break;
      case 'aborted':
        check(position?.state === 'intent', 'Invalid journal release');
        this.totals[e.mode].open--;
        this.totals[e.mode].total = this.totals[e.mode].total.minus(position.order.notional);
        this.positions.delete(key);
        this.counts.failed++;
        break;
      case 'placed':
        check(position?.state === 'intent' && e.id, 'Invalid journal placement');
        position.state = 'placed';
        position.id = e.id;
        this.counts.completed++;
        break;
      case 'closed':
      case 'cancelled':
        check(position?.state === 'placed' && position.id === e.id, 'Invalid journal cancellation');
        this.totals[e.mode].open--;
        position.state = 'cancelled';
        break;
      case 'skipped':
        this.counts.skipped++;
        break;
      case 'failed':
        this.counts.failed++;
        break;
      case 'request':
        check(e.fingerprint && !this.requests.has(key), 'Invalid webhook reservation');
        this.requests.set(key, e.fingerprint);
        break;
      default:
        throw new InputError('Unknown journal record');
    }
  }
  record(event: Event) {
    check(!this.broken, 'Journal requires recovery');
    const hash = digest(JSON.stringify([1, this.last, event]));
    try {
      if (this.fd !== undefined) {
        writeFileSync(this.fd, JSON.stringify({ v: 1, prev: this.last, event, hash }) + '\n');
        fsyncSync(this.fd);
      }
      this.apply(event);
      this.last = hash;
    } catch {
      this.broken = true;
      throw new InputError('Journal write failed');
    }
  }
  usage(mode: Mode) {
    const { open, total } = this.totals[mode];
    return { open, total: total.toFixed() };
  }
  summary() {
    return {
      ...this.counts,
      openOrders: this.usage('live').open,
      pending: [...this.positions.values()].filter((p) => p.state === 'intent').length,
      simulated: [...this.positions.values()].filter((p) => p.state === 'simulated').length,
    };
  }
}

function file(path: string, flags: number) {
  const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.nlink === 1, 'Journal must be a regular file with one hard link');
    return fd;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}
export function status(path: string) {
  const fd = file(path, constants.O_RDONLY);
  try {
    return new Ledger(fd).summary();
  } finally {
    closeSync(fd);
  }
}
export function lockJournal(path: string, create = true) {
  const full = resolve(path),
    lock = full + '.lock';
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new InputError('Cannot acquire journal lock');
  }
  let fd: number | undefined;
  function close() {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      rmdirSync(lock);
    }
  }
  try {
    fd = file(full, constants.O_RDWR | constants.O_APPEND | (create ? constants.O_CREAT : 0));
    const directory = openSync(dirname(full), constants.O_RDONLY);
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    return { ledger: new Ledger(fd), close };
  } catch (e) {
    close();
    throw e;
  }
}
