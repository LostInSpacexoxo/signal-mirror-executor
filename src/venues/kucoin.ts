import { randomUUID } from 'node:crypto';
import { SpotClient, FuturesClient } from 'kucoin-api';
import { check, type Market } from '../model.js';
import { confirmed, numberField, orderId, snapshot, type Options, type Venue } from './shared.js';
export function kucoin(market: Market, opts: Options): Venue {
  if (market === 'spot') {
    const c = new SpotClient(opts, { timeout: 10000 });
    return {
      async snapshot(base, quote) {
        const symbol = base + '-' + quote,
          p = { symbol };
        const [info, book, t] = await Promise.all([
          c.getSymbol(p),
          c.getOrderBookLevel20(p),
          c.getTicker(p),
        ]);
        const r = info.data;
        check(r.symbol === symbol && r.enableTrading, 'Instrument unavailable');
        return snapshot(
          symbol,
          t.data.price,
          book.data,
          r.priceIncrement,
          r.baseIncrement,
          r.baseMinSize,
          r.minFunds,
        );
      },
      async place(o) {
        const r = await c.submitHFOrder({
          clientOid: randomUUID(),
          symbol: o.instrument,
          side: o.side,
          type: 'limit',
          size: o.size,
          price: o.price,
        });
        return orderId(r.data.orderId);
      },
      async isTerminal(o, id) {
        const r = await c.getHFOrderDetailsByOrderId({ symbol: o.instrument, orderId: id });
        return r.data.id === id && r.data.active === false;
      },
      async cancel(o, id) {
        const r = await c.cancelHFOrder({ orderId: id, symbol: o.instrument });
        confirmed(r.data.orderId === id);
      },
    };
  }
  const c = new FuturesClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const symbol = (base === 'BTC' ? 'XBT' : base) + quote + 'M',
        p = { symbol };
      const [info, book, t] = await Promise.all([
        c.getSymbol(p),
        c.getPartOrderBookLevel2Depth20(p),
        c.getTicker(p),
      ]);
      const r = info.data;
      check(
        r.symbol === symbol &&
          !r.isInverse &&
          r.expireDate == null &&
          r.status === 'Open' &&
          r.settleCurrency === quote,
        'Instrument unavailable',
      );
      return snapshot(
        symbol,
        t.data.price,
        book.data,
        r.tickSize,
        r.lotSize,
        r.lotSize,
        '0',
        r.multiplier,
      );
    },
    async place(o) {
      const r = await c.submitOrder({
        clientOid: randomUUID(),
        symbol: o.instrument,
        side: o.side,
        type: 'limit',
        size: numberField(o.size),
        price: o.price,
        leverage: 1,
      });
      return orderId(r.data.orderId);
    },
    async isTerminal(_o, id) {
      const r = await c.getOrderByOrderId({ orderId: id });
      return r.data.id === id && r.data.status === 'done';
    },
    async cancel(_o, id) {
      confirmed((await c.cancelOrderById({ orderId: id })).data.cancelledOrderIds.includes(id));
    },
  };
}
