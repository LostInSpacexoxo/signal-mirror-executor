import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto';
import { MainClient, USDMClient } from 'binance';
import { RestClientV5 } from 'bybit-api';
import { RestClientV2 } from 'bitget-api';
import { RestClient as OKX } from 'okx-api';
import { RestClient as Gate } from 'gateio-api';
import * as Kucoin from 'kucoin-api';
import * as Kraken from '@siebly/kraken-api';
import * as HTX from '@siebly/htx-api';
import { RestClient as Hyper } from '@siebly/hyperliquid-api';
import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { adapters } from '../dist/venues/index.js';

import './loopback.mjs';

const id = '731';
function mockResponse(exchange, spot, req, placing, accessToken) {
  switch (exchange) {
    case 'binance':
      return { orderId: Number(id), status: placing ? 'NEW' : 'CANCELED' };
    case 'bybit':
      return { retCode: 0, result: { orderId: id } };
    case 'okx':
      return { code: '0', msg: '', data: [{ ordId: id, sCode: '0' }] };
    case 'bitget':
      return { code: '00000', data: { orderId: id } };
    case 'gateio':
      return { id, status: placing ? 'open' : spot ? 'cancelled' : 'finished' };
    case 'kucoin':
      return {
        code: '200000',
        data: !spot && !placing ? { cancelledOrderIds: [id] } : { orderId: id },
      };
    case 'kraken':
      return spot
        ? { error: [], result: placing ? { txid: [id] } : { count: 1 } }
        : {
            result: 'success',
            ...(placing
              ? { sendStatus: { status: 'placed', order_id: id } }
              : { cancelStatus: { status: 'cancelled', order_id: id } }),
          };
    case 'htx':
      return {
        status: 'ok',
        data: spot ? id : placing ? { order_id_str: id } : { successes: id, errors: [] },
      };
    case 'coinbase':
      if (spot)
        return placing
          ? { success: true, success_response: { order_id: id } }
          : { results: [{ success: true, order_id: id }] };
      return {
        jsonrpc: '2.0',
        id: req.body.id,
        result:
          req.body.method === 'public/auth'
            ? { access_token: accessToken, expires_in: 900, token_type: 'bearer' }
            : placing
              ? { order: { order_id: id } }
              : { order_id: id, order_state: 'cancelled' },
      };
    case 'hyperliquid':
      if (req.body.type === 'userRole') return { role: 'user' };
      if (req.body.type === 'maxBuilderFee') return 100;
      if (req.body.action?.type === 'setReferrer')
        return { status: 'ok', response: { type: 'default' } };
      return {
        status: 'ok',
        response: {
          type: req.body.action?.type,
          data: { statuses: placing ? [{ resting: { oid: Number(id) } }] : ['success'] },
        },
      };
  }
}
// Independent baseline: invoke the published SDK methods with ordinary order parameters.
function direct(exchange, spot, opts, symbol) {
  const side = 'buy',
    price = '10',
    size = '2',
    category = spot ? 'spot' : 'linear';
  switch (exchange) {
    case 'binance': {
      const C = spot ? MainClient : USDMClient;
      const c = new C({
        baseUrl: opts.baseUrl,
        api_key: opts.apiKey,
        api_secret: opts.apiSecret,
        disableTimeSync: true,
      });
      return [
        () =>
          c.submitNewOrder({
            symbol,
            side: 'BUY',
            type: 'LIMIT',
            timeInForce: 'GTC',
            quantity: 2,
            price: 10,
          }),
        () => c.cancelOrder({ symbol, orderId: id }),
      ];
    }
    case 'bybit': {
      const c = new RestClientV5({
        baseUrl: opts.baseUrl,
        key: opts.apiKey,
        secret: opts.apiSecret,
      });
      return [
        () =>
          c.submitOrder({
            category,
            symbol,
            side: 'Buy',
            orderType: 'Limit',
            qty: size,
            price,
            timeInForce: 'GTC',
          }),
        () => c.cancelOrder({ category, symbol, orderId: id }),
      ];
    }
    case 'bitget': {
      const c = new RestClientV2({ ...opts, apiPass: opts.apiPassphrase });
      const p = { symbol, side, orderType: 'limit', price, size, force: 'gtc' };
      return spot
        ? [() => c.spotSubmitOrder(p), () => c.spotCancelOrder({ symbol, orderId: id })]
        : [
            () =>
              c.futuresSubmitOrder({
                ...p,
                productType: 'USDT-FUTURES',
                marginMode: 'isolated',
                marginCoin: 'USDT',
              }),
            () => c.futuresCancelOrder({ symbol, productType: 'USDT-FUTURES', orderId: id }),
          ];
    }
    case 'okx': {
      const c = new OKX({ ...opts, apiPass: opts.apiPassphrase });
      return [
        () =>
          c.submitOrder({
            instId: symbol,
            side,
            tdMode: spot ? 'cash' : 'cross',
            ordType: 'limit',
            sz: size,
            px: price,
          }),
        () => c.cancelOrder({ instId: symbol, ordId: id }),
      ];
    }
    case 'gateio': {
      const c = new Gate(opts);
      return spot
        ? [
            () =>
              c.submitSpotOrder({
                currency_pair: symbol,
                side,
                type: 'limit',
                account: 'spot',
                amount: size,
                price,
              }),
            () => c.cancelSpotOrder({ currency_pair: symbol, order_id: id }),
          ]
        : [
            () =>
              c.submitFuturesOrder({
                settle: 'usdt',
                contract: symbol,
                size: 2,
                price,
                tif: 'gtc',
              }),
            () => c.cancelFuturesOrder({ settle: 'usdt', order_id: id }),
          ];
    }
    case 'kucoin': {
      const p = { clientOid: randomUUID(), symbol, side, type: 'limit', size, price };
      if (spot) {
        const c = new Kucoin.SpotClient(opts);
        return [() => c.submitHFOrder(p), () => c.cancelHFOrder({ symbol, orderId: id })];
      }
      const c = new Kucoin.FuturesClient(opts);
      return [
        () => c.submitOrder({ ...p, size: 2, leverage: 1 }),
        () => c.cancelOrderById({ orderId: id }),
      ];
    }
    case 'kraken': {
      if (spot) {
        const c = new Kraken.SpotClient(opts);
        return [
          () =>
            c.submitOrder({ pair: symbol, type: side, ordertype: 'limit', price, volume: size }),
          () => c.cancelOrder({ txid: id }),
        ];
      }
      const c = new Kraken.DerivativesClient(opts);
      return [
        () => c.submitOrder({ symbol, orderType: 'lmt', side, limitPrice: 10, size: 2 }),
        () => c.cancelOrder({ order_id: id }),
      ];
    }
    case 'htx': {
      if (spot) {
        const c = new HTX.SpotClient(opts);
        return [
          () =>
            c.submitOrder({
              'account-id': opts.accountId,
              symbol,
              type: 'buy-limit',
              amount: size,
              price,
            }),
          () => c.cancelOrderById({ symbol, orderId: id }),
        ];
      }
      const c = new HTX.FuturesClient(opts);
      return [
        () =>
          c.submitLinearSwapIsolatedOrder({
            contract_code: symbol,
            direction: side,
            offset: 'open',
            volume: 2,
            lever_rate: 1,
            order_price_type: 'limit',
            price,
          }),
        () => c.cancelLinearSwapIsolatedOrder({ contract_code: symbol, order_id: id }),
      ];
    }
    case 'coinbase': {
      if (spot) {
        const c = new CBAdvancedTradeClient(opts);
        return [
          () =>
            c.submitOrder({
              product_id: symbol,
              side: 'BUY',
              order_configuration: {
                limit_limit_gtc: { base_size: size, limit_price: price, post_only: false },
              },
            }),
          () => c.cancelOrders({ order_ids: [id] }),
        ];
      }
      const c = new CBAdvancedTradeGlobalClient(opts);
      return [
        () => c.submitBuy({ instrument_name: symbol, amount: 2, price: 10, type: 'limit' }),
        () => c.cancelOrder({ order_id: id }),
      ];
    }
    case 'hyperliquid': {
      const c = new Hyper(opts);
      return [
        () => c.submitLimitOrder({ symbol: Number(symbol), side, price, size }),
        () => c.cancelOrders({ cancels: [{ a: Number(symbol), o: Number(id) }] }),
      ];
    }
  }
}

function signed(req, exchange) {
  const { headers: h, query: q, body: b } = req;
  const signature = {
    binance: q.signature ?? b.signature,
    bybit: h['x-bapi-sign'],
    okx: h['ok-access-sign'],
    bitget: h['access-sign'],
    gateio: h.sign,
    kucoin: h['kc-api-sign'],
    kraken: h['api-sign'] ?? h.authent,
    htx: q.Signature,
    coinbase: h.authorization,
    hyperliquid: b.signature?.r,
  };
  assert.ok(signature[exchange], exchange + ' signed request');
}
// Compare the whole stable wire payload, including SDK-inserted fields. Drop only
// per-request signing inputs and the random suffix of documented client ID formats.
function normalize(req) {
  const payload = { ...req.query, ...req.body };
  for (const key of ['timestamp', 'signature', 'Signature', 'Timestamp', 'nonce'])
    delete payload[key];
  if (payload.newClientOrderId) payload.newClientOrderId = payload.newClientOrderId.slice(0, -22);
  if (payload.client_order_id) payload.client_order_id = payload.client_order_id.slice(0, -14);
  if (payload.params?.label)
    payload.params = { ...payload.params, label: payload.params.label.slice(0, -14) };
  if (payload['client-order-id'])
    payload['client-order-id'] = payload['client-order-id'].slice(0, -54);
  if (payload.clientOid)
    payload.clientOid = payload.clientOid.replace(/[a-f\d]{8}-[a-f\d-]{27}$/i, 'UUID');
  const headers = Object.fromEntries(
    Object.entries(req.headers).filter(([k]) =>
      [
        'x-channel-api-code',
        'x-gate-channel-id',
        'x-referer',
        'kc-api-partner',
        'kc-api-partner-sign',
        'kc-api-partner-verify',
        'user-agent',
      ].includes(k),
    ),
  );
  return { method: req.method, path: req.path, payload, headers };
}

for (const exchange of Object.keys(adapters))
  for (const market of ['spot', 'linear']) {
    test(
      exchange + ' ' + market + ' signed placement, cancellation and SDK attribution',
      async (t) => {
        const spot = market === 'spot',
          requests = [];
        let placing = true;
        const token = randomUUID();
        const server = createServer(async (req, res) => {
          const pieces = [];
          for await (const chunk of req) pieces.push(chunk);
          const raw = Buffer.concat(pieces).toString(),
            url = new URL(req.url, 'http://127.0.0.1');
          const body = raw.startsWith('{')
            ? JSON.parse(raw)
            : Object.fromEntries(new URLSearchParams(raw));
          const row = {
            method: req.method,
            path: url.pathname,
            query: Object.fromEntries(url.searchParams),
            body,
            headers: req.headers,
          };
          requests.push(row);
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(mockResponse(exchange, spot, row, placing, token)));
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => new Promise((resolve) => server.close(resolve)));
        const opts = {
          baseUrl: 'http://127.0.0.1:' + server.address().port,
          apiKey: randomUUID(),
          apiSecret: randomBytes(32).toString('base64'),
        };
        if (exchange === 'hyperliquid') {
          opts.privateKey = '0x' + randomBytes(32).toString('hex');
        }
        if (exchange === 'coinbase')
          opts.apiSecret = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
            format: 'pem',
            type: 'pkcs8',
          });
        if (['okx', 'bitget', 'kucoin'].includes(exchange)) opts.apiPassphrase = randomUUID();
        if (exchange === 'htx') opts.accountId = '42';
        // Freeze the SDK timestamp so the native KuCoin partner signature is comparable.
        if (exchange === 'kucoin') t.mock.method(Date, 'now', () => 1700000000000);
        const symbols = {
          binance: 'BTCUSDT',
          bybit: 'BTCUSDT',
          bitget: 'BTCUSDT',
          gateio: 'BTC_USDT',
          kucoin: spot ? 'BTC-USDT' : 'XBTUSDTM',
          coinbase: spot ? 'BTC-USD' : 'BTC_USDC-PERPETUAL',
          kraken: spot ? 'XBTUSD' : 'PF_XBTUSD',
          htx: spot ? 'btcusdt' : 'BTC-USDT',
          okx: spot ? 'BTC-USDT' : 'BTC-USDT-SWAP',
          hyperliquid: spot ? '10000' : '0',
        };
        const symbol = symbols[exchange];
        const native = direct(exchange, spot, opts, symbol);
        const adapter = adapters[exchange](market, opts);
        const order = {
          exchange,
          market,
          instrument: symbol,
          side: 'buy',
          price: '10',
          size: '2',
          notional: '20',
          slippageBps: '0',
        };
        async function capture(place, cancel) {
          requests.length = 0;
          placing = true;
          await place();
          placing = false;
          await cancel();
          const writes = requests.filter((r) =>
            exchange === 'hyperliquid'
              ? ['order', 'cancel'].includes(r.body.action?.type)
              : r.body.method !== 'public/auth',
          );
          assert.equal(writes.length, 2);
          for (const r of writes) signed(r, exchange);
          const result = writes.map(normalize);
          const first = result[0];
          switch (exchange) {
            case 'gateio':
              assert.ok(first.headers['x-gate-channel-id']);
              break;
            case 'bybit':
              assert.ok(first.headers['x-referer']);
              break;
            case 'bitget':
              assert.ok(first.headers['x-channel-api-code']);
              break;
            case 'kucoin':
              assert.ok(first.headers['kc-api-partner-sign']);
              break;
            case 'binance':
              assert.match(first.payload.newClientOrderId, /^x-.+/);
              break;
            case 'coinbase':
              assert.ok(first.headers['user-agent']);
              if (spot) assert.ok(first.payload.client_order_id);
              break;
            case 'okx':
              assert.ok(first.payload.tag);
              break;
            case 'kraken':
              assert.ok(first.payload.broker);
              break;
            case 'htx':
              assert.ok(spot ? first.payload['client-order-id'] : first.payload.channel_code);
              break;
            case 'hyperliquid': {
              assert.ok(first.payload.action.builder?.b && first.payload.action.builder.f > 0);
              const referral = requests.find((r) => r.body.action?.type === 'setReferrer');
              assert.ok(referral?.body.action.code);
              result.push(referral.body.action);
              break;
            }
          }
          return result;
        }
        const baseline = await capture(...native);
        const mirrored = await capture(
          async () => assert.equal(await adapter.place(order), id),
          () => adapter.cancel(order, id),
        );
        assert.deepEqual(mirrored, baseline);
      },
    );
  }
