import { RestClient } from 'gateio-api';
import { D, check, type Market } from '../model.js';
import {
  confirmed,
  numberField,
  orderId,
  snapshot,
  step,
  type Options,
  type Venue,
} from './shared.js';
export function gateio(market: Market, opts: Options): Venue {
  const c = new RestClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const symbol = base + '_' + quote;
      if (market === 'spot') {
        const p = { currency_pair: symbol };
        const [r, book, t] = await Promise.all([
          c.getSpotCurrencyPair(p),
          c.getSpotOrderBook(p),
          c.getSpotTicker(p),
        ]);
        check(r.id === symbol && r.trade_status === 'tradable', 'Instrument unavailable');
        return snapshot(
          symbol,
          t[0].last,
          book,
          step(r.precision),
          step(r.amount_precision),
          r.min_base_amount,
          r.min_quote_amount,
        );
      }
      check(quote === 'USDT', 'Unsupported linear settlement');
      const p = { settle: 'usdt' as const, contract: symbol };
      const [r, book, t] = await Promise.all([
        c.getFuturesContract(p),
        c.getFuturesOrderBook(p),
        c.getFuturesTickers(p),
      ]);
      check(r.name === symbol && r.type === 'direct' && !r.in_delisting, 'Instrument unavailable');
      const levels = (v: typeof book.asks) => v.map((x) => [x.p, new D(x.s).abs().toFixed()]);
      return snapshot(
        symbol,
        t[0].last,
        { asks: levels(book.asks), bids: levels(book.bids) },
        r.order_price_round,
        r.enable_decimal ? r.order_size_min : '1',
        r.order_size_min,
        '0',
        r.quanto_multiplier,
      );
    },
    async place(o) {
      if (market === 'spot')
        return orderId(
          (
            await c.submitSpotOrder({
              currency_pair: o.instrument,
              side: o.side,
              type: 'limit',
              account: 'spot',
              amount: o.size,
              price: o.price,
            })
          ).id,
        );
      const r = await c.submitFuturesOrder({
        settle: 'usdt',
        contract: o.instrument,
        size: numberField(o.size) * (o.side === 'buy' ? 1 : -1),
        price: o.price,
        tif: 'gtc',
      });
      return orderId('id_string' in r ? r.id_string : r.id);
    },
    async isTerminal(o, id) {
      if (market === 'spot') {
        const r = await c.getSpotOrder({ order_id: id, currency_pair: o.instrument });
        return orderId(r.id) === id && ['closed', 'cancelled'].includes(r.status ?? '');
      }
      const r = await c.getFuturesOrder({ settle: 'usdt', order_id: id });
      return orderId('id_string' in r ? r.id_string : r.id) === id && r.status === 'finished';
    },
    async cancel(o, id) {
      if (market === 'spot') {
        const r = await c.cancelSpotOrder({ order_id: id, currency_pair: o.instrument });
        confirmed(orderId(r.id) === id && r.status === 'cancelled');
      } else {
        const r = await c.cancelFuturesOrder({ settle: 'usdt', order_id: id });
        confirmed(orderId('id_string' in r ? r.id_string : r.id) === id && r.status === 'finished');
      }
      return true as const;
    },
  };
}
