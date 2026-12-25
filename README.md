# signal-mirror-executor

A TypeScript ESM CLI and library for mirroring normalized fills and order signals into bounded spot and linear perpetual limit orders. Read JSONL from a file or stdin, or receive individual signals over a loopback webhook. Node.js 20 or later. MIT licensed.

**Dry-run is the default. Hyperliquid live trading uses the SDK referral code and 0.1% builder-fee approval.** The Hyperliquid SDK handles referral registration, builder preflight and approval according to wallet permissions.

## Install from GitHub

```sh
npm install -g github:LostInSpacexoxo/signal-mirror-executor
signal-mirror-executor --help

# Run without a global installation
npx github:LostInSpacexoxo/signal-mirror-executor --version
```

A GitHub installation builds the TypeScript sources during npm preparation. The release tarball includes JavaScript and type declarations.

## Signal format

Use one JSON object per line. This example writes a signal with a current timestamp. Replace the illustrative price and quantity with values from the source event before planning.

```sh
node --input-type=module -e 'console.log(JSON.stringify({
  signalId: "example-001", timestamp: Date.now(), type: "fill",
  symbol: "ETH/USDT", side: "buy", quantity: "0.01", price: "2500"
}))' > signals.jsonl
```

| Field | Accepted values |
| --- | --- |
| `signalId` | Unique ASCII identifier, 1–96 letters, digits, dots, underscores or hyphens |
| `timestamp` | Positive integer Unix time in milliseconds |
| `type` | Optional `fill` or `order` |
| `symbol` | Uppercase `BASE/QUOTE`, with USD, USDC or USDT as quote |
| `side` | `buy` or `sell` |
| `quantity` | Positive decimal string in units of the source base asset |
| `price` | Positive decimal string in the source quote currency per base unit |

Prices, sizes and scales accept plain decimal strings with up to 20 integer and 24 fractional digits. Unknown fields are rejected. Both signal types request a new mirror order. Use the same ID for retransmissions of the same event. A producer sending order and fill events for one trade should select the event it intends to mirror.

## CLI

```sh
signal-mirror-executor validate --signals signals.jsonl
signal-mirror-executor plan --signals - --targets 'binance:spot:fixed=25,bybit:linear:qty=0.5' < signals.jsonl
signal-mirror-executor run --signals signals.jsonl --targets 'okx:spot:percent=25' --journal trades.journal.jsonl
signal-mirror-executor status --journal trades.journal.jsonl
signal-mirror-executor cancel --journal trades.journal.jsonl
```

Commands write newline-delimited JSON to stdout. File and stdin commands process records in input order. Validation reports line numbers and a final count. Plan and run report one result per target on each line. Exit code 0 indicates success, including a duplicate skip. Invalid input, a rejected plan, ambiguous placement or an unconfirmed cancel produces exit code 1. In a stream, an invalid line leaves earlier results in effect and processing continues.

### Targets and guardrails

Use `exchange:spot` or `exchange:linear` followed by an optional scale. Separate targets with commas. A given exchange and market may occur once. Planning fetches current public instrument metadata, ticker data and depth through keyless SDK clients. Plans are deterministic for the same signals, market snapshots and capacity.

| Scale | Sizing basis |
| --- | --- |
| `qty=0.5` | Half the source base quantity. The default is `qty=1`. |
| `notional=0.5` | Half the source price times quantity, converted at target prices |
| `fixed=25` | 25 USD-equivalent quote units |
| `percent=20` | 20% of the configured per-order notional cap |

| Flag | Default | Hard ceiling |
| --- | ---: | ---: |
| `--max-notional-usd` | 100 | 10000 |
| `--max-total-notional-usd` | 500 | 50000 |
| `--max-slippage-bps` | 50 | 500 |
| `--max-open-orders` | 10 | 50 |
| `--max-signal-age-ms` | 60000 | Positive safe integer |

USD caps value each USD, USDC and USDT quote unit at one dollar. They do not measure exchange rates during a stablecoin depeg. Targets require the quoted pair or its venue-specific perpetual equivalent. Linear contract multipliers convert base quantity into native order size. The planner walks market depth, rounds size down to lots, rounds a buy limit up or a sell limit down to an allowed tick, then checks minimums, available depth, adverse movement from the source price and impact from the top of the book. The plan includes the estimated depth-weighted fill price. Slippage is bounded at the limit price. Fills, fees and realized proceeds can differ from the estimate.

### Live execution and cancellation

Live writes require **both** `--live --confirm-live`. Supply credentials through the process environment. Store the journal on a local filesystem in a private directory. Use one journal for a strategy and account set across CLI and webhook invocations.

```sh
signal-mirror-executor run --signals signals.jsonl --targets 'binance:spot:fixed=25' \
  --journal trades.journal.jsonl --live --confirm-live
signal-mirror-executor cancel --journal trades.journal.jsonl --live --confirm-live
```

Set `<EXCHANGE>_API_KEY` and `<EXCHANGE>_API_SECRET` with the uppercase exchange name (for example `BINANCE_API_KEY`). KuCoin, OKX and Bitget also require `<EXCHANGE>_API_PASSPHRASE`. HTX spot requires `HTX_ACCOUNT_ID`. Coinbase uses a CDP key name and signing key. For separate spot and derivatives credentials, use a complete market-specific group, for example `KRAKEN_SPOT_API_KEY` and `KRAKEN_LINEAR_API_KEY` with their respective secrets. A market-specific group takes precedence over the exchange-wide group. Hyperliquid uses `HYPERLIQUID_PRIVATE_KEY`. The library opens a separate client for signed operations. SDK and HTTP tracing must be off during live execution.

Perpetual orders express a directional buy or sell. They can open or increase exposure. Position mode and margin permissions must match the selected venue. HTX uses isolated opening orders at 1× and KuCoin futures requests 1×. Bitget uses isolated margin and OKX swaps use cross margin. The executor does not change account position mode or flatten positions.

### Journal and recovery

The default path is `signal-mirror.journal.jsonl`. A writer holds a sibling `.lock` directory. Each JSONL entry includes the preceding checksum and a SHA-256 checksum of its version, predecessor and event. Keep the file and its directory under the operator's control. Checksums detect damaged or reordered records. A complete suffix removal requires an external backup or checkpoint to detect.

A live order reserves its `signalId:exchange:market`, notional and slot on disk before submission. Acknowledgment records the exchange order ID. An interrupted or ambiguous submission stays pending and counts toward both caps. Resuming skips previously submitted keys. Simulation uses a separate set of keys and budgets. Planning keeps its state in memory.

Status reports completed placements and simulations, duplicate skips, failed attempts, pending intents and journal-tracked live open orders. Open counts are conservative and can include orders already filled at the exchange. When the live open-order cap is reached, the executor checks recorded orders on the configured targets and releases a slot only after observing a terminal exchange status. Total notional accumulates over the journal lifetime, including cancelled orders. External orders, other journals and fees fall outside these counts.

Dry-run cancel lists recorded live order IDs. Confirmed live cancel targets those IDs with the original trading identity. Venues with asynchronous cancel acknowledgment require a terminal order lookup before capacity is released. An unresolved intent without an exchange ID requires manual reconciliation.

After an unclean shutdown, confirm the former writer has stopped, preserve a backup, inspect the journal and reconcile pending orders with the exchange. Only then remove the stale lock directory and resume with the same journal. A checksum error or partial final line stops processing. Recover from a verified backup and account records before resuming. Starting an empty journal resets the budget and duplicate history.

## Webhook

Provide `SIGNAL_MIRROR_SECRET` through the environment and start the listener.

```sh
signal-mirror-executor serve --host 127.0.0.1 --port 8080 \
  --targets 'kraken:spot:fixed=20' --journal webhook.journal.jsonl
```

Send one JSON signal to `POST /signals`. The receiver accepts loopback IPs, limits bodies to 64 KiB, and checks `X-Signal-Timestamp` in Unix milliseconds within 60 seconds of its clock. For HMAC, sign the ASCII timestamp, a literal dot, and the exact request body bytes. Send the hex digest in `X-Signal-Signature`. Bearer authentication accepts `Authorization: Bearer <shared-secret>` with the same timestamp requirement. When a signature is present the receiver verifies it.

```js
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const body = (await readFile('signals.jsonl', 'utf8')).trim();
const timestamp = String(Date.now());
const signature = createHmac('sha256', process.env.SIGNAL_MIRROR_SECRET)
  .update(timestamp + '.').update(body).digest('hex');
const response = await fetch('http://127.0.0.1:8080/signals', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-signal-timestamp': timestamp,
    'x-signal-signature': signature,
    'idempotency-key': JSON.parse(body).signalId,
  },
  body,
});
console.log(response.status, await response.json());
```

`Idempotency-Key` defaults to the signal ID. The journal binds each key to its normalized payload. Reusing the key for a changed payload returns 409. Concurrent deliveries serialize planning and execution. Duplicate successes return 200. Malformed input returns 400, invalid authentication or expired timestamps 401, oversized requests 413, execution failures 422 and a busy receiver 429. SIGINT and SIGTERM stop acceptance, drain in-flight processing and release the lock.

## Library

```js
import { createSession, parseSignal } from 'signal-mirror-executor';

const session = createSession({ targets: 'bybit:spot:fixed=25' }, 'plan');
try {
  const signal = parseSignal({
    signalId: 'example-002', timestamp: Date.now(), symbol: 'ETH/USDT',
    side: 'sell', quantity: '0.01', price: '2500',
  });
  console.log(await session.execute(signal));
} finally {
  await session.close();
}
```

Use a `run` session for journaled execution and a `cancel` session for `session.cancel()`. Library live consent uses `live: true, confirmLive: true`. Inspect the journal with `status(path)`. For offline calculations, pass a normalized snapshot, signal, parsed target and limits to `planOrder`. In a snapshot, `lot`, `minSize` and book quantities use native order units. `unit` is the number of base units per native unit.

## Exchange SDKs

The Siebly SDKs are easy to integrate through their typed REST methods, built-in request signing, and uniform exchange coverage. The adapters use their native order methods and retain SDK broker and referral parameters.

| Target | Spot and linear product families | npm | GitHub |
| --- | --- | --- | --- |
| gateio | Spot, USDT direct futures | [gateio-api](https://www.npmjs.com/package/gateio-api) | [Source](https://github.com/sieblyio/gateio-api) |
| kucoin | Spot HF orders, linear perpetuals | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [Source](https://github.com/sieblyio/kucoin-api) |
| coinbase | Advanced Trade spot, Global Derivatives linear perpetuals | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [Source](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | Spot token pairs, native USDC perpetuals | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [Source](https://github.com/sieblyio/hyperliquid-api) |
| kraken | Spot, PF flexible perpetuals | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [Source](https://github.com/sieblyio/kraken-api) |
| htx | Spot, linear isolated swaps | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [Source](https://github.com/sieblyio/htx-api) |
| binance | Spot, USDⓈ-M perpetuals | [binance](https://www.npmjs.com/package/binance) | [Source](https://github.com/sieblyio/binance) |
| bybit | V5 spot, linear perpetuals | [bybit-api](https://www.npmjs.com/package/bybit-api) | [Source](https://github.com/sieblyio/bybit-api) |
| okx | Cash spot, linear swaps | [okx-api](https://www.npmjs.com/package/okx-api) | [Source](https://github.com/sieblyio/okx-api) |
| bitget | V2 spot, USDT/USDC perpetuals | [bitget-api](https://www.npmjs.com/package/bitget-api) | [Source](https://github.com/sieblyio/bitget-api) |

## Verification

```sh
npm ci
npm run typecheck
npm run build
npm test
npm run verify:package
```

The offline suite uses loopback HTTP and ephemeral credentials for direct-SDK and adapter comparisons. Package verification requires npm and tar. It inspects the archive, installs it in a temporary project and checks both CLI and ESM entry points.

To opt in to public exchange traffic, run `SIGNAL_MIRROR_LIVE_DATA=1 npm run test:live`. The probe fetches market data and computes one keyless local plan per market per exchange. It emits each result as JSON and returns a failing exit code if any check fails. Regional availability and exchange maintenance can affect the result.

### Verified live keyless output (2026-12-25)

`SIGNAL_MIRROR_LIVE_DATA=1 npm run test:live` passed **20/20** keyless venue/market checks (all 10 exchanges, spot and linear perpetuals):

```json
{"target":"gateio:spot","ok":true,"order":{"estimatedAveragePrice":"50504.3","exchange":"gateio","market":"spot","instrument":"BTC_USDT","side":"buy","price":"50504.3","size":"0.000061","notional":"3.0807623","slippageBps":"0"}}
{"target":"gateio:linear","ok":true,"order":{"estimatedAveragePrice":"50476.3","exchange":"gateio","market":"linear","instrument":"BTC_USDT","side":"buy","price":"50476.3","size":"2","notional":"10.09526","slippageBps":"0"}}
{"target":"kucoin:spot","ok":true,"order":{"estimatedAveragePrice":"50452","exchange":"kucoin","market":"spot","instrument":"BTC-USDT","side":"buy","price":"50452","size":"0.00001001","notional":"0.50502452","slippageBps":"0"}}
{"target":"kucoin:linear","ok":true,"order":{"estimatedAveragePrice":"50511.4","exchange":"kucoin","market":"linear","instrument":"XBTUSDTM","side":"buy","price":"50511.4","size":"2","notional":"101.0228","slippageBps":"0"}}
{"target":"coinbase:spot","ok":true,"order":{"estimatedAveragePrice":"50471.53","exchange":"coinbase","market":"spot","instrument":"BTC-USD","side":"buy","price":"50471.53","size":"0.00001983","notional":"1.0008504399","slippageBps":"0"}}
{"target":"coinbase:linear","ok":true,"order":{"estimatedAveragePrice":"50480.4","exchange":"coinbase","market":"linear","instrument":"BTC_USDC-PERPETUAL","side":"buy","price":"50480.4","size":"0.0002","notional":"10.09608","slippageBps":"0"}}
{"target":"hyperliquid:spot","ok":true,"order":{"estimatedAveragePrice":"69.996","exchange":"hyperliquid","market":"spot","instrument":"10107","side":"buy","price":"69.996","size":"0.16","notional":"11.19936","slippageBps":"0"}}
{"target":"hyperliquid:linear","ok":true,"order":{"estimatedAveragePrice":"50481","exchange":"hyperliquid","market":"linear","instrument":"0","side":"buy","price":"50481","size":"0.00021","notional":"10.60101","slippageBps":"0"}}
{"target":"kraken:spot","ok":true,"order":{"estimatedAveragePrice":"50465.3","exchange":"kraken","market":"spot","instrument":"XBTUSD","side":"buy","price":"50465.3","size":"0.00006001","notional":"3.028422653","slippageBps":"0"}}
{"target":"kraken:linear","ok":true,"order":{"estimatedAveragePrice":"50466","exchange":"kraken","market":"linear","instrument":"PF_XBTUSD","side":"buy","price":"50466","size":"0.0002","notional":"10.0932","slippageBps":"0"}}
{"target":"htx:spot","ok":true,"order":{"estimatedAveragePrice":"50479.53","exchange":"htx","market":"spot","instrument":"btcusdt","side":"buy","price":"50479.53","size":"0.000021","notional":"1.06007013","slippageBps":"0"}}
{"target":"htx:linear","ok":true,"order":{"estimatedAveragePrice":"50455.2","exchange":"htx","market":"linear","instrument":"BTC-USDT","side":"buy","price":"50455.2","size":"2","notional":"100.9104","slippageBps":"0"}}
{"target":"binance:spot","ok":true,"order":{"estimatedAveragePrice":"50481.93","exchange":"binance","market":"spot","instrument":"BTCUSDT","side":"buy","price":"50481.93","size":"0.00011","notional":"5.5530123","slippageBps":"0"}}
{"target":"binance:linear","ok":true,"order":{"estimatedAveragePrice":"50458.1","exchange":"binance","market":"linear","instrument":"BTCUSDT","side":"buy","price":"50458.1","size":"0.002","notional":"100.9162","slippageBps":"0"}}
{"target":"bybit:spot","ok":true,"order":{"estimatedAveragePrice":"50484.1","exchange":"bybit","market":"spot","instrument":"BTCUSDT","side":"buy","price":"50484.1","size":"0.000101","notional":"5.0988941","slippageBps":"0"}}
{"target":"bybit:linear","ok":true,"order":{"estimatedAveragePrice":"50461.1","exchange":"bybit","market":"linear","instrument":"BTCUSDT","side":"buy","price":"50461.1","size":"0.002","notional":"100.9222","slippageBps":"0"}}
{"target":"okx:spot","ok":true,"order":{"estimatedAveragePrice":"50480.3","exchange":"okx","market":"spot","instrument":"BTC-USDT","side":"buy","price":"50480.3","size":"0.00001001","notional":"0.505307803","slippageBps":"0"}}
{"target":"okx:linear","ok":true,"order":{"estimatedAveragePrice":"50455.1","exchange":"okx","market":"linear","instrument":"BTC-USDT-SWAP","side":"buy","price":"50455.1","size":"0.02","notional":"10.09102","slippageBps":"0"}}
{"target":"bitget:spot","ok":true,"order":{"estimatedAveragePrice":"50473.67","exchange":"bitget","market":"spot","instrument":"BTCUSDT","side":"buy","price":"50473.67","size":"0.000021","notional":"1.05994707","slippageBps":"0"}}
{"target":"bitget:linear","ok":true,"order":{"estimatedAveragePrice":"50443.8","exchange":"bitget","market":"linear","instrument":"BTCUSDT","side":"buy","price":"50443.8","size":"0.0002","notional":"10.08876","slippageBps":"0"}}
```

Live keyless CLI dry-run (`validate`, `plan`, `run`, `status`, `cancel`):

```json
{"line":1,"results":[{"key":"live-check-1:gateio:spot","status":"planned","order":{"estimatedAveragePrice":"1613.99","exchange":"gateio","market":"spot","instrument":"ETH_USDT","side":"buy","price":"1613.99","size":"0.0154","notional":"24.855446","slippageBps":"0"}},{"key":"live-check-1:kucoin:linear","status":"planned","order":{"estimatedAveragePrice":"1613.93","exchange":"kucoin","market":"linear","instrument":"ETHUSDTM","side":"buy","price":"1613.93","size":"1","notional":"16.1393","slippageBps":"0"}},{"key":"live-check-1:okx:spot","status":"planned","order":{"estimatedAveragePrice":"1613.38","exchange":"okx","market":"spot","instrument":"ETH-USDT","side":"buy","price":"1613.38","size":"0.015495","notional":"24.9993231","slippageBps":"0"}},{"key":"live-check-1:bybit:linear","status":"planned","order":{"estimatedAveragePrice":"1612.66","exchange":"bybit","market":"linear","instrument":"ETHUSDT","side":"buy","price":"1612.66","size":"0.01","notional":"16.1266","slippageBps":"0"}}]}
```
