import { check, type Exchange, type Market } from '../model.js';
import type { Options, Venue } from './shared.js';
import { binance } from './binance.js';
import { bitget } from './bitget.js';
import { bybit } from './bybit.js';
import { coinbase } from './coinbase.js';
import { gateio } from './gateio.js';
import { htx } from './htx.js';
import { hyperliquid } from './hyperliquid.js';
import { kraken } from './kraken.js';
import { kucoin } from './kucoin.js';
import { okx } from './okx.js';

export const adapters = {
  binance,
  bitget,
  bybit,
  coinbase,
  gateio,
  htx,
  hyperliquid,
  kraken,
  kucoin,
  okx,
};
export const feeNotice = 'Hyperliquid uses the SDK referral code and 0.1% builder-fee approval.';
const traceVars = [
  'GATETRACE',
  'KUCOINTRACE',
  'CBTRACE',
  'HTXTRACE',
  'KRAKENTRACE',
  'BYBITTRACE',
  'BITGETTRACE',
  'OKXTRACE',
  'BINANCETRACE',
  'NODE_DEBUG',
  'DEBUG',
];
const tracingAtImport = traceVars.some((k) => process.env[k]);
export function credentials(exchange: Exchange, market: Market): Options {
  check(
    !tracingAtImport && !traceVars.some((k) => process.env[k]),
    'Disable HTTP and SDK debugging before live trading',
  );
  const common = exchange.toUpperCase() + '_',
    scoped = common + market.toUpperCase() + '_';
  const prefix = Object.keys(process.env).some((k) => k.startsWith(scoped)) ? scoped : common;
  function env(key: string): string {
    const name = prefix + key,
      value = process.env[name];
    check(value && value.trim(), 'Missing ' + name);
    return value;
  }
  if (exchange === 'hyperliquid') return { privateKey: env('PRIVATE_KEY') };
  const options: Options = { apiKey: env('API_KEY'), apiSecret: env('API_SECRET') };
  if (['kucoin', 'okx', 'bitget'].includes(exchange)) options.apiPassphrase = env('API_PASSPHRASE');
  if (exchange === 'htx' && market === 'spot') options.accountId = env('ACCOUNT_ID');
  return options;
}
export function venue(exchange: Exchange, market: Market, signed = false): Venue {
  return adapters[exchange](market, signed ? credentials(exchange, market) : {});
}
