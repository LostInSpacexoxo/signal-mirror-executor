import { SpotClient, FuturesClient } from '@siebly/htx-api';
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
export function htx(market: Market, opts: Options): Venue {
  if (market === 'spot') {
    const c = new SpotClient(opts, { timeout: 10000 });
    return {
      async snapshot(base, quote) {
        const symbol = (base + quote).toLowerCase();
        const [info, book, t] = await Promise.all([
          c.getMarketSymbolsSettings({ symbols: symbol }),
          c.getMarketDepth({ symbol, type: 'step0' }),
          c.getTicker({ symbol }),
        ]);
        const r = listed(info.data.find((x) => x.symbol === symbol && x.state === 'online'));
        return snapshot(
          symbol,
          t.tick.close,
          book.tick,
          step(r.pp),
          step(r.ap),
          r.lominoa ?? step(r.ap),
          r.minov,
        );
      },
      async place(o) {
        const r = await c.submitOrder({
          'account-id': listed(opts.accountId),
          symbol: o.instrument,
          type: o.side === 'buy' ? 'buy-limit' : 'sell-limit',
          price: o.price,
          amount: o.size,
        });
        confirmed(r.status === 'ok');
        return orderId(r.data);
      },
      async isTerminal(_o, id) {
        const r = await c.getOrder({ orderId: id });
        return (
          r.status === 'ok' &&
          orderId(r.data.id) === id &&
          ['partial-canceled', 'canceled', 'filled'].includes(r.data.state)
        );
      },
      async cancel(o, id) {
        const r = await c.cancelOrderById({ symbol: o.instrument, orderId: id });
        confirmed(r.status === 'ok' && r.data === id);
      },
    };
  }
  const c = new FuturesClient(opts, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const contract_code = base + '-' + quote,
        p = { contract_code };
      const [info, book, t] = await Promise.all([
        c.getLinearSwapContractInfo(p),
        c.getLinearSwapMarketDepth({ ...p, type: 'step0' }),
        c.getLinearSwapTickers({ ...p, business_type: 'swap' }),
      ]);
      const r = listed(
        info.data.find(
          (x) =>
            x.contract_code === contract_code &&
            x.contract_status === 1 &&
            x.business_type === 'swap',
        ),
      );
      return snapshot(
        contract_code,
        t.ticks[0].close,
        book.tick,
        r.price_tick,
        '1',
        '1',
        '0',
        r.contract_size,
      );
    },
    async place(o) {
      const r = await c.submitLinearSwapIsolatedOrder({
        contract_code: o.instrument,
        direction: o.side,
        offset: 'open',
        volume: numberField(o.size),
        lever_rate: 1,
        order_price_type: 'limit',
        price: o.price,
      });
      confirmed(r.status === 'ok');
      return orderId(r.data.order_id_str);
    },
    async isTerminal(o, id) {
      const r = await c.getLinearSwapIsolatedOrderInfo({
        contract_code: o.instrument,
        order_id: id,
      });
      return (
        r.status === 'ok' &&
        r.data.some((x) => x.order_id_str === id && [5, 6, 7].includes(x.status))
      );
    },
    async cancel(o, id) {
      const r = await c.cancelLinearSwapIsolatedOrder({
        contract_code: o.instrument,
        order_id: id,
      });
      confirmed(r.status === 'ok' && r.data.successes === id);
    },
  };
}
