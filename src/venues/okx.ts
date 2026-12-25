import { RestClient } from 'okx-api';
import { type Market } from '../model.js';
import { listed, confirmed, orderId, snapshot, type Options, type Venue } from './shared.js';
export function okx(market: Market, opts: Options): Venue {
  const c = new RestClient({ ...opts, apiPass: opts.apiPassphrase }, { timeout: 10000 });
  const spot = market === 'spot';
  return {
    async snapshot(base, quote) {
      const instId = [base, quote, ...(spot ? [] : ['SWAP'])].join('-');
      const [info, depth, ticker] = await Promise.all([
        c.getInstruments({ instId, instType: spot ? 'SPOT' : 'SWAP' }),
        c.getOrderBook({ instId, sz: '100' }),
        c.getTicker({ instId }),
      ]);
      const r = listed(
        info.find(
          (x) =>
            x.instId === instId &&
            x.state === 'live' &&
            (spot || (x.ctType === 'linear' && x.ctValCcy === base)),
        ),
      );
      return snapshot(
        instId,
        ticker[0].last,
        depth[0],
        r.tickSz,
        r.lotSz,
        r.minSz,
        '0',
        spot ? '1' : r.ctVal,
      );
    },
    async place(o) {
      const [r] = await c.submitOrder({
        instId: o.instrument,
        side: o.side,
        tdMode: spot ? 'cash' : 'cross',
        ordType: 'limit',
        sz: o.size,
        px: o.price,
      });
      confirmed(r.sCode === '0');
      return orderId(r.ordId);
    },
    async isTerminal(o, id) {
      const rows = await c.getOrderDetails({ instId: o.instrument, ordId: id });
      return rows.some(
        (r) => r.ordId === id && ['canceled', 'filled', 'mmp_canceled'].includes(r.state),
      );
    },
    async cancel(o, id) {
      const [r] = await c.cancelOrder({ instId: o.instrument, ordId: id });
      confirmed(r.sCode === '0' && r.ordId === id);
    },
  };
}
