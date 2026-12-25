import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { check, type Market } from '../model.js';
import {
  dec,
  confirmed,
  numberField,
  orderId,
  snapshot,
  type Options,
  type Venue,
} from './shared.js';
export function coinbase(market: Market, opts: Options): Venue {
  if (market === 'spot') {
    const c = new CBAdvancedTradeClient(opts, { timeout: 10000 });
    return {
      async snapshot(base, quote) {
        const product_id = base + '-' + quote,
          p = { product_id };
        const [r, book] = await Promise.all([
          c.getPublicProduct(p),
          c.getPublicProductBook({ ...p, limit: 100 }),
        ]);
        check(
          r.product_id === product_id &&
            r.product_type === 'SPOT' &&
            !r.trading_disabled &&
            !r.cancel_only &&
            !r.is_disabled,
          'Instrument unavailable',
        );
        const levels = (rows: typeof book.pricebook.asks) => rows.map((x) => [x.price, x.size]);
        return snapshot(
          product_id,
          r.price,
          { asks: levels(book.pricebook.asks), bids: levels(book.pricebook.bids) },
          r.price_increment,
          r.base_increment,
          r.base_min_size,
          r.quote_min_size,
        );
      },
      async place(o) {
        const r = await c.submitOrder({
          product_id: o.instrument,
          side: o.side === 'buy' ? 'BUY' : 'SELL',
          order_configuration: {
            limit_limit_gtc: { base_size: o.size, limit_price: o.price, post_only: false },
          },
        });
        confirmed(r.success);
        return orderId(r.success_response?.order_id);
      },
      async isTerminal(_o, id) {
        const { order } = await c.getOrder({ order_id: id });
        return (
          order.order_id === id &&
          ['FILLED', 'CANCELLED', 'EXPIRED', 'FAILED'].includes(order.status)
        );
      },
      async cancel(_o, id) {
        const [r] = (await c.cancelOrders({ order_ids: [id] })).results;
        confirmed(r.success && r.order_id === id);
      },
    };
  }
  const c = new CBAdvancedTradeGlobalClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const instrument_name = base + '_' + quote + '-PERPETUAL',
        p = { instrument_name };
      const [r, book, t] = await Promise.all([
        c.getInstrument(p),
        c.getOrderBook({ ...p, depth: 100 }),
        c.getTicker(p),
      ]);
      check(
        r.instrument_name === instrument_name && r.instrument_type === 'linear' && r.is_active,
        'Instrument unavailable',
      );
      const schedule = r.tick_size_steps;
      const bands = !schedule ? [] : Array.isArray(schedule) ? schedule : [schedule];
      const data = snapshot(
        instrument_name,
        t.last_price,
        book,
        r.tick_size,
        r.contract_size,
        r.min_trade_amount,
        '0',
      );
      return {
        ...data,
        tickBands: bands.map((b) => ({ above: dec(b.above_price), tick: dec(b.tick_size) })),
      };
    },
    async place(o) {
      const p = {
        instrument_name: o.instrument,
        amount: numberField(o.size),
        price: numberField(o.price),
        type: 'limit' as const,
      };
      const r = o.side === 'buy' ? await c.submitBuy(p) : await c.submitSell(p);
      return orderId(r.order.order_id);
    },
    async isTerminal(_o, id) {
      const r = await c.getOrderState({ order_id: id });
      return r.order_id === id && ['filled', 'cancelled', 'rejected'].includes(r.order_state);
    },
    async cancel(_o, id) {
      const r = await c.cancelOrder({ order_id: id });
      confirmed(r.order_id === id && r.order_state === 'cancelled');
      return true as const;
    },
  };
}
