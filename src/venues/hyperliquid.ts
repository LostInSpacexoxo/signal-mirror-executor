import { RestClient } from '@siebly/hyperliquid-api';
import { check, type Market } from '../model.js';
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
export function hyperliquid(market: Market, opts: Options): Venue {
  const c = new RestClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      let coin: string, asset: number, digits: number, last: string;
      if (market === 'spot') {
        const [meta, contexts] = await c.getSpotAssetContexts();
        const byIndex = new Map(meta.tokens.map((t) => [t.index, t]));
        const pair = listed(
          meta.universe.find(
            (r) =>
              byIndex.get(r.tokens[0])?.name === base && byIndex.get(r.tokens[1])?.name === quote,
          ),
        );
        coin = pair.name;
        asset = 10000 + pair.index;
        digits = listed(byIndex.get(pair.tokens[0])).szDecimals;
        last = listed(contexts.find((x) => x.coin === coin)).markPx;
      } else {
        check(quote === 'USDC', 'Unsupported linear settlement');
        const [meta, contexts] = await c.getPerpAssetContexts();
        asset = meta.universe.findIndex((r) => r.name === base && !r.isDelisted);
        check(asset >= 0, 'Instrument unavailable');
        coin = base;
        digits = meta.universe[asset].szDecimals;
        last = contexts[asset].markPx;
      }
      const book = await c.getOrderBook({ coin });
      const levels = (v: (typeof book.levels)[0]) => v.map((r) => [r.px, r.sz]);
      return {
        ...snapshot(
          String(asset),
          last,
          { bids: levels(book.levels[0]), asks: levels(book.levels[1]) },
          step(Math.max(0, (market === 'spot' ? 8 : 6) - digits)),
          step(digits),
          step(digits),
          '10',
        ),
        significantDigits: 5,
      };
    },
    async place(o) {
      const r = await c.submitLimitOrder({
        symbol: numberField(o.instrument),
        side: o.side,
        price: o.price,
        size: o.size,
      });
      confirmed(r.status === 'ok');
      const s = r.response.data.statuses[0];
      confirmed(!('error' in s));
      return orderId('resting' in s ? s.resting.oid : s.filled.oid);
    },
    async isTerminal(_o, id) {
      const r = await c.getOrderStatus({ oid: id });
      return (
        r.status === 'order' &&
        orderId(r.order.order.oid) === id &&
        /^(filled|canceled|rejected)$|Canceled$|Rejected$/.test(r.order.status)
      );
    },
    async cancel(o, id) {
      const r = await c.cancelOrders({
        cancels: [{ a: numberField(o.instrument), o: numberField(id) }],
      });
      confirmed(r.status === 'ok' && r.response.data.statuses[0] === 'success');
      return true as const;
    },
  };
}
