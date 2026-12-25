import { RestClientV2 } from 'bitget-api';
import { D, check, type Market } from '../model.js';
import { listed, confirmed, orderId, snapshot, step, type Options, type Venue } from './shared.js';
export function bitget(market: Market, opts: Options): Venue {
  const c = new RestClientV2({ ...opts, apiPass: opts.apiPassphrase }, { timeout: 10000 });
  function product(symbol: string) {
    check(/(USDT|USDC)$/.test(symbol), 'Unsupported settlement currency');
    return symbol.endsWith('USDT') ? ('USDT-FUTURES' as const) : ('USDC-FUTURES' as const);
  }
  return {
    async snapshot(base, quote) {
      const symbol = base + quote;
      if (market === 'spot') {
        const [info, depth, ticker] = await Promise.all([
          c.getSpotSymbolInfo({ symbol }),
          c.getSpotOrderBookDepth({ symbol, limit: '100' }),
          c.getSpotTicker({ symbol }),
        ]);
        const r = listed(info.data.find((x) => x.symbol === symbol && x.status === 'online'));
        return snapshot(
          symbol,
          ticker.data[0].lastPr,
          depth.data,
          step(r.pricePrecision),
          step(r.quantityPrecision),
          r.minTradeAmount,
          r.minTradeUSDT,
        );
      }
      const params = { symbol, productType: product(symbol) };
      const [info, depth, ticker] = await Promise.all([
        c.getFuturesContractConfig(params),
        c.getFuturesMergeDepth(params),
        c.getFuturesTicker(params),
      ]);
      const r = listed(
        info.data.find(
          (x) => x.symbol === symbol && x.symbolType === 'perpetual' && x.symbolStatus === 'normal',
        ),
      );
      return snapshot(
        symbol,
        ticker.data[0].lastPr,
        depth.data,
        new D(step(r.pricePlace)).times(r.priceEndStep).toFixed(),
        r.sizeMultiplier,
        r.minTradeNum,
        r.minTradeUSDT,
      );
    },
    async place(o) {
      const p = {
        symbol: o.instrument,
        side: o.side,
        orderType: 'limit' as const,
        price: o.price,
        size: o.size,
        force: 'gtc' as const,
      };
      const r =
        market === 'spot'
          ? await c.spotSubmitOrder(p)
          : await c.futuresSubmitOrder({
              ...p,
              productType: product(p.symbol),
              marginMode: 'isolated',
              marginCoin: p.symbol.slice(-4),
            });
      confirmed(r.code === '00000');
      return orderId(r.data.orderId);
    },
    async isTerminal(o, id) {
      if (market === 'spot') {
        const r = await c.getSpotOrder({ orderId: id });
        return (
          r.code === '00000' &&
          r.data.some((x) => x.orderId === id && ['filled', 'cancelled'].includes(x.status))
        );
      }
      const r = await c.getFuturesOrder({
        symbol: o.instrument,
        orderId: id,
        productType: product(o.instrument),
      });
      return (
        r.code === '00000' &&
        r.data.orderId === id &&
        ['filled', 'canceled', 'cancelled'].includes(r.data.state)
      );
    },
    async cancel(o, id) {
      const p = { symbol: o.instrument, orderId: id };
      const r =
        market === 'spot'
          ? await c.spotCancelOrder(p)
          : await c.futuresCancelOrder({ ...p, productType: product(p.symbol) });
      confirmed(r.code === '00000' && r.data.orderId === id);
    },
  };
}
