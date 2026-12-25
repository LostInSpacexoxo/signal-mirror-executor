import { MainClient, USDMClient } from 'binance';
import { type Market } from '../model.js';
import {
  listed,
  confirmed,
  numberField,
  orderId,
  snapshot,
  type Options,
  type Venue,
} from './shared.js';

export function binance(market: Market, opts: Options): Venue {
  const options = {
    api_key: opts.apiKey,
    api_secret: opts.apiSecret,
    baseUrl: opts.baseUrl,
    disableTimeSync: true,
  };
  const client =
    market === 'spot'
      ? new MainClient(options, { timeout: 10000 })
      : new USDMClient(options, { timeout: 10000 });
  return {
    async snapshot(base, quote) {
      const symbol = base + quote;
      const [info, book, ticker] = await Promise.all([
        client.getExchangeInfo(),
        client.getOrderBook({ symbol, limit: 100 }),
        client.getSymbolPriceTicker({ symbol }),
      ]);
      const row = listed(
        info.symbols.find(
          (r) =>
            r.symbol === symbol &&
            r.status === 'TRADING' &&
            (!('contractType' in r) || r.contractType === 'PERPETUAL'),
        ),
      );
      const price = listed(row.filters.find((f) => f.filterType === 'PRICE_FILTER'));
      const lot = listed(row.filters.find((f) => f.filterType === 'LOT_SIZE'));
      const cost = listed(
        row.filters.find((f) => f.filterType === 'MIN_NOTIONAL' || f.filterType === 'NOTIONAL'),
      );
      return snapshot(
        symbol,
        Array.isArray(ticker)
          ? listed(ticker.find((r) => r.symbol === symbol)).price
          : ticker.price,
        book,
        price.tickSize,
        lot.stepSize,
        lot.minQty,
        'minNotional' in cost ? cost.minNotional : cost.notional,
      );
    },
    async place(o) {
      const r = await client.submitNewOrder({
        symbol: o.instrument,
        side: o.side === 'buy' ? 'BUY' : 'SELL',
        type: 'LIMIT',
        timeInForce: 'GTC',
        quantity: numberField(o.size),
        price: numberField(o.price),
      });
      return orderId(r.orderId);
    },
    async isTerminal(o, id) {
      const r = await client.getOrder({ symbol: o.instrument, orderId: id });
      return (
        orderId(r.orderId) === id &&
        ['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED'].includes(r.status)
      );
    },
    async cancel(o, id) {
      const r = await client.cancelOrder({ symbol: o.instrument, orderId: id });
      confirmed(orderId(r.orderId) === id && r.status === 'CANCELED');
      return true as const;
    },
  };
}
