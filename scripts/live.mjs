import { Decimal } from 'decimal.js';
import { exchanges, limits, parseSignal, parseTargets, planOrder } from '../dist/index.js';
import { venue } from '../dist/venues/index.js';

if (process.env.SIGNAL_MIRROR_LIVE_DATA !== '1') {
  console.log(
    JSON.stringify({
      skipped: true,
      reason: 'Set SIGNAL_MIRROR_LIVE_DATA=1 to enable public market requests',
    }),
  );
} else {
  for (const exchange of exchanges)
    for (const market of ['spot', 'linear']) {
      const target = exchange + ':' + market;
      try {
        const base = exchange === 'hyperliquid' && market === 'spot' ? 'HYPE' : 'BTC';
        const quote =
          exchange === 'kraken' || (exchange === 'coinbase' && market === 'spot')
            ? 'USD'
            : exchange === 'hyperliquid' || exchange === 'coinbase'
              ? 'USDC'
              : 'USDT';
        const publicClient = venue(exchange, market);
        const data = await publicClient.snapshot(base, quote);
        const top = Decimal.min(...data.asks.map(([price]) => price));
        const minUnits = Decimal.max(
          data.minSize,
          new Decimal(data.minNotional).div(top).div(data.unit),
        );
        const qty = minUnits.div(data.lot).ceil().plus(1).times(data.lot).times(data.unit);
        const signal = parseSignal({
          signalId: 'public-probe',
          symbol: base + '/' + quote,
          side: 'buy',
          timestamp: Date.now(),
          price: top.toFixed(),
          quantity: qty.toFixed(),
        });
        const order = planOrder(
          signal,
          parseTargets(target)[0],
          data,
          limits({ maxNotionalUsd: '10000', maxTotalNotionalUsd: '50000' }),
        );
        console.log(JSON.stringify({ target, ok: true, order }));
      } catch {
        console.log(
          JSON.stringify({
            target,
            ok: false,
            error: 'Public snapshot or dry-run planning failed',
          }),
        );
        process.exitCode = 1;
      }
    }
}
