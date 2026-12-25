import './loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { adapters } from '../dist/venues/index.js';
import { planOrder, parseTargets, parseSignal } from '../dist/index.js';

const book = { asks: [['10', '2000']], bids: [['9.99', '2000']] };
function fixture(exchange, spot, path, body) {
  switch (exchange) {
    case 'binance':
      if (path.endsWith('exchangeInfo'))
        return {
          symbols: [
            {
              symbol: 'BTCUSDT',
              status: 'TRADING',
              ...(spot ? {} : { contractType: 'PERPETUAL' }),
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' },
                spot
                  ? { filterType: 'NOTIONAL', minNotional: '1' }
                  : { filterType: 'MIN_NOTIONAL', notional: '1' },
              ],
            },
          ],
        };
      return path.endsWith('depth') ? book : { symbol: 'BTCUSDT', price: '10' };
    case 'bybit':
      if (path.includes('instruments-info'))
        return {
          retCode: 0,
          result: {
            list: [
              {
                symbol: 'BTCUSDT',
                status: 'Trading',
                priceFilter: { tickSize: '0.01' },
                ...(spot
                  ? {
                      lotSizeFilter: { minOrderAmt: '1', basePrecision: '0.1', minOrderQty: '0.1' },
                    }
                  : {
                      contractType: 'LinearPerpetual',
                      lotSizeFilter: { qtyStep: '0.1', minOrderQty: '0.1', minNotionalValue: '1' },
                    }),
              },
            ],
          },
        };
      return {
        retCode: 0,
        result: path.endsWith('orderbook')
          ? { a: book.asks, b: book.bids }
          : { list: [{ symbol: 'BTCUSDT', lastPrice: '10' }] },
      };
    case 'bitget': {
      const row = spot
        ? {
            symbol: 'BTCUSDT',
            status: 'online',
            pricePrecision: '2',
            quantityPrecision: '1',
            minTradeAmount: '0.1',
            minTradeUSDT: '1',
          }
        : {
            symbol: 'BTCUSDT',
            symbolType: 'perpetual',
            symbolStatus: 'normal',
            pricePlace: '2',
            priceEndStep: '1',
            sizeMultiplier: '0.1',
            minTradeNum: '0.1',
            minTradeUSDT: '1',
          };
      return {
        code: '00000',
        data: /book|depth/.test(path) ? book : /ticker/.test(path) ? [{ lastPr: '10' }] : [row],
      };
    }
    case 'gateio': {
      if (path.includes('currency_pairs'))
        return {
          id: 'BTC_USDT',
          trade_status: 'tradable',
          precision: 2,
          amount_precision: 1,
          min_base_amount: '0.1',
          min_quote_amount: '1',
        };
      if (path.includes('contracts'))
        return {
          name: 'BTC_USDT',
          type: 'direct',
          order_price_round: '0.01',
          order_size_min: 1,
          quanto_multiplier: '0.1',
        };
      if (path.endsWith('order_book'))
        return spot ? book : { asks: [{ p: '10', s: 2000 }], bids: [{ p: '9.99', s: 2000 }] };
      return [{ last: '10' }];
    }
    case 'kucoin': {
      let data = book;
      if (path.includes('level1') || path.endsWith('ticker')) data = { price: '10' };
      if (path.includes('symbols'))
        data = {
          symbol: 'BTC-USDT',
          enableTrading: true,
          priceIncrement: '0.01',
          baseIncrement: '0.1',
          baseMinSize: '0.1',
          minFunds: '1',
        };
      if (path.includes('contracts'))
        data = {
          symbol: 'XBTUSDTM',
          isInverse: false,
          status: 'Open',
          expireDate: null,
          settleCurrency: 'USDT',
          tickSize: 0.01,
          lotSize: 1,
          multiplier: 0.1,
        };
      return { code: '200000', data };
    }
    case 'coinbase':
      if (spot)
        return path.endsWith('product_book')
          ? {
              pricebook: {
                asks: [{ price: '10', size: '2000' }],
                bids: [{ price: '9.99', size: '2000' }],
              },
            }
          : {
              product_id: 'BTC-USD',
              product_type: 'SPOT',
              price: '10',
              price_increment: '0.01',
              base_increment: '0.1',
              base_min_size: '0.1',
              quote_min_size: '1',
            };
      return {
        jsonrpc: '2.0',
        id: body.id,
        result: body.method.endsWith('ticker')
          ? { last_price: 10 }
          : body.method.endsWith('order_book')
            ? book
            : {
                instrument_name: 'BTC_USDC-PERPETUAL',
                instrument_type: 'linear',
                is_active: true,
                tick_size: 0.01,
                contract_size: 0.1,
                min_trade_amount: 0.1,
              },
      };
    case 'kraken':
      if (spot)
        return {
          error: [],
          result: {
            XXBTZUSD: path.endsWith('AssetPairs')
              ? {
                  altname: 'XBTUSD',
                  status: 'online',
                  tick_size: '0.01',
                  lot_decimals: 1,
                  ordermin: '0.1',
                  costmin: '1',
                }
              : path.endsWith('Depth')
                ? book
                : { c: ['10', '1'] },
          },
        };
      return {
        result: 'success',
        ...(path.endsWith('instruments')
          ? {
              instruments: [
                {
                  symbol: 'PF_XBTUSD',
                  type: 'flexible_futures',
                  tradeable: true,
                  tickSize: 0.01,
                  contractValueTradePrecision: 1,
                  contractSize: 1,
                },
              ],
            }
          : path.endsWith('orderbook')
            ? { orderBook: book }
            : { ticker: { last: 10 } }),
      };
    case 'htx':
      if (path.includes('market-symbols'))
        return {
          status: 'ok',
          data: [{ symbol: 'btcusdt', state: 'online', pp: 2, ap: 1, minov: 1 }],
        };
      if (path.includes('contract_info'))
        return {
          status: 'ok',
          data: [
            {
              contract_code: 'BTC-USDT',
              business_type: 'swap',
              contract_status: 1,
              price_tick: 0.01,
              contract_size: 0.1,
            },
          ],
        };
      if (path.includes('depth')) return { status: 'ok', tick: book };
      return spot
        ? { status: 'ok', tick: { close: 10 } }
        : { status: 'ok', ticks: [{ close: 10 }] };
    case 'okx':
      return {
        code: '0',
        msg: '',
        data: [
          path.endsWith('instruments')
            ? {
                state: 'live',
                instId: spot ? 'BTC-USDT' : 'BTC-USDT-SWAP',
                tickSz: '0.01',
                lotSz: '1',
                minSz: '1',
                ctType: 'linear',
                ctValCcy: 'BTC',
                ctVal: '0.1',
              }
            : path.endsWith('books')
              ? book
              : { last: '10' },
        ],
      };
    case 'hyperliquid':
      if (body.type === 'allPerpMetas') return [{ universe: [{ name: 'BTC', szDecimals: 2 }] }];
      if (body.type === 'perpDexs') return [null];
      if (body.type === 'spotMeta')
        return {
          tokens: [
            { index: 1, name: 'BTC' },
            { index: 0, name: 'USDC' },
          ],
          universe: [{ index: 1, name: '@1', tokens: [1, 0] }],
        };
      if (body.type === 'l2Book')
        return {
          coin: body.coin,
          levels: [[{ px: '9.99', sz: '2000' }], [{ px: '10', sz: '2000' }]],
        };
      if (spot)
        return [
          {
            universe: [{ index: 1, name: '@1', tokens: [1, 0] }],
            tokens: [
              { name: 'BTC', szDecimals: 2, index: 1 },
              { name: 'USDC', szDecimals: 2, index: 0 },
            ],
          },
          [{ coin: '@1', markPx: '10' }],
        ];
      return [{ universe: [{ name: 'BTC', szDecimals: 2 }] }, [{ markPx: '10' }]];
  }
}

for (const [exchange, adapter] of Object.entries(adapters))
  for (const market of ['spot', 'linear']) {
    test(exchange + ' ' + market + ' keyless public snapshot and contract sizing', async (t) => {
      const spot = market === 'spot',
        methods = [];
      const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        methods.push({
          url: req.url,
          keys: Object.keys(req.headers),
          method: req.method,
          action: body.method ?? body.type,
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(fixture(exchange, spot, path, body)));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => new Promise((resolve) => server.close(resolve)));
      const quote =
        exchange === 'hyperliquid'
          ? 'USDC'
          : exchange === 'kraken' || (exchange === 'coinbase' && spot)
            ? 'USD'
            : exchange === 'coinbase'
              ? 'USDC'
              : 'USDT';
      const snap = await adapter(market, {
        baseUrl: 'http://127.0.0.1:' + server.address().port,
      }).snapshot('BTC', quote);
      assert.ok(methods.length >= 2);
      for (const r of methods) {
        assert.doesNotMatch(
          r.keys.join(' ') + r.url,
          /access-key|api-key|api-sign|apikey|signature|authorization/i,
        );
        if (r.method === 'POST')
          assert.match(
            r.action,
            /^(?:public\/|metaAndAssetCtxs$|spotMetaAndAssetCtxs$|l2Book$|allPerpMetas$|perpDexs$|spotMeta$)/,
          );
      }
      assert.equal(snap.last, '10');
      const order = planOrder(
        parseSignal({
          signalId: 'quote',
          timestamp: Date.now(),
          symbol: 'BTC/' + quote,
          side: 'buy',
          price: '10',
          quantity: '2',
        }),
        parseTargets(exchange + ':' + market)[0],
        snap,
      );
      assert.equal(order.notional, '20');
      assert.equal(
        order.size,
        !spot && ['gateio', 'kucoin', 'okx', 'htx'].includes(exchange) ? '20' : '2',
      );
    });
  }
