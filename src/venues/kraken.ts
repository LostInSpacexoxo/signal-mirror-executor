import { SpotClient, DerivativesClient } from '@siebly/kraken-api';
import { type Market } from '../model.js';
import {
  confirmed,
  listed,
  numberField,
  orderId,
  snapshot,
  step,
  type Options,
  type Venue,
} from './shared.js';
export function kraken(market: Market, opts: Options): Venue {
  const alias = (base: string) => (base === 'BTC' ? 'XBT' : base);
  if (market === 'spot') {
    const c = new SpotClient(opts, { timeout: 10000 });
    return {
      async snapshot(base, quote) {
        const pair = alias(base) + quote;
        const [info, book, t] = await Promise.all([
          c.getAssetPairs({ pair }),
          c.getOrderBook({ pair, count: 100 }),
          c.getTicker({ pair }),
        ]);
        const [key, r] = listed(
          Object.entries(info.result).find(([, x]) => x.altname === pair && x.status === 'online'),
        );
        return snapshot(
          pair,
          t.result[key].c[0],
          book.result[key],
          r.tick_size ?? step(r.pair_decimals),
          step(r.lot_decimals),
          r.ordermin,
          r.costmin,
        );
      },
      async place(o) {
        const r = await c.submitOrder({
          pair: o.instrument,
          type: o.side,
          ordertype: 'limit',
          volume: o.size,
          price: o.price,
        });
        return orderId(r.result.txid?.[0]);
      },
      async isTerminal(_o, id) {
        const r = await c.getOrders({ txid: id });
        return ['closed', 'canceled', 'expired'].includes(r.result[id]?.status);
      },
      async cancel(_o, id) {
        const r = await c.cancelOrder({ txid: id });
        confirmed(r.result.count === 1 && !r.result.pending);
        return true as const;
      },
    };
  }
  const c = new DerivativesClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const symbol = 'PF_' + alias(base) + quote;
      const [info, book, t] = await Promise.all([
        c.getInstruments(),
        c.getOrderbook({ symbol }),
        c.getTicker({ symbol }),
      ]);
      const r = listed(
        info.instruments.find(
          (x) => x.symbol.toUpperCase() === symbol && x.tradeable && x.type === 'flexible_futures',
        ),
      );
      const lot = step(r.contractValueTradePrecision);
      return snapshot(
        symbol,
        t.ticker.last,
        book.orderBook,
        r.tickSize,
        lot,
        lot,
        '0',
        r.contractSize,
      );
    },
    async place(o) {
      const r = await c.submitOrder({
        orderType: 'lmt',
        symbol: o.instrument,
        side: o.side,
        size: numberField(o.size),
        limitPrice: numberField(o.price),
      });
      confirmed(['placed', 'filled', 'partiallyFilled'].includes(r.sendStatus.status));
      return orderId(r.sendStatus.order_id);
    },
    async isTerminal(_o, id) {
      const r = await c.getOrderStatus({ orderIds: [id] });
      return r.orders.some(
        (x) =>
          x.order.orderId === id && ['FULLY_EXECUTED', 'CANCELLED', 'REJECTED'].includes(x.status),
      );
    },
    async cancel(_o, id) {
      const r = await c.cancelOrder({ order_id: id });
      confirmed(r.cancelStatus.status === 'cancelled');
      return true as const;
    },
  };
}
