import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const stale = {
  signalId: 'old',
  timestamp: 1,
  quantity: '1',
  price: '12',
  symbol: 'ETH/USD',
  side: 'sell',
};
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'mirror-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    cwd,
    run(args, input) {
      const { stdout, status, stderr } = spawnSync(process.execPath, [cli, ...args], {
        cwd,
        input,
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(stderr, '');
      return {
        code: status,
        lines: stdout
          .trim()
          .split('\n')
          .map((s) => JSON.parse(s)),
      };
    },
  };
}
test('CLI validates file and stdin records and redacts malformed input', (t) => {
  const { run, cwd } = fixture(t),
    sentinel = randomUUID();
  const src = [JSON.stringify(stale), JSON.stringify({ ...stale, extra: sentinel }), sentinel].join(
    '\n',
  );
  writeFileSync(join(cwd, 'signals'), src);
  for (const path of ['signals', '-']) {
    const r = run(['validate', '--signals', path], src);
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines.at(-1), { valid: 1, invalid: 2 });
    assert.ok(!JSON.stringify(r).includes(sentinel));
  }
  assert.deepEqual(run(['validate', '--signals', '-'], JSON.stringify(stale)).lines, [
    { valid: 1, invalid: 0 },
  ]);
});
test('plan, run, status and cancel JSON and live flag gates', (t) => {
  const { run, cwd } = fixture(t),
    input = JSON.stringify(stale);
  const args = ['--targets', 'kraken:spot', '--signals', '-'];
  const plan = run(['plan', ...args], input);
  assert.equal(plan.code, 1);
  assert.match(plan.lines[0].results[0].reason, /age/);
  const path = join(cwd, 'signal-mirror.journal.jsonl');
  assert.equal(existsSync(path), false);
  assert.equal(run(['run', ...args, '--live'], input).code, 1);
  assert.equal(run(['run', ...args, '--confirm-live'], input).code, 1);
  assert.equal(existsSync(path), false);
  assert.equal(run(['run', ...args], input).code, 1);
  const s = run(['status', '--journal', path]);
  assert.equal(s.code, 0);
  assert.equal(s.lines[0].failed, 1);
  assert.deepEqual(run(['cancel', '--journal', path]).lines, [{ results: [] }]);
  assert.equal(run(['plan', ...args, '--api-key', randomUUID()], input).code, 1);
  assert.equal(run(['plan', ...args, '--max-notional-usd', '10001'], input).code, 1);
  const warning = run(
    ['run', '--targets', 'hyperliquid:linear', '--signals', '-', '--live', '--confirm-live'],
    '',
  );
  assert.match(warning.lines[0].notice, /referral code and 0.1%/);
});
test('serve binds loopback and releases the journal on SIGTERM', async (t) => {
  const { cwd } = fixture(t);
  const secret = randomUUID(),
    proc = spawn(process.execPath, [cli, 'serve', '--port', '0', '--targets', 'kraken:spot'], {
      cwd,
      env: { ...process.env, SIGNAL_MIRROR_SECRET: secret },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  t.after(() => {
    if (proc.exitCode === null) proc.kill();
  });
  const lines = createInterface({ input: proc.stdout });
  const [line] = await once(lines, 'line');
  const address = JSON.parse(line).listening;
  assert.equal(address.address, '127.0.0.1');
  const r = await fetch('http://127.0.0.1:' + address.port + '/signals', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + secret, 'x-signal-timestamp': String(Date.now()) },
    body: JSON.stringify(stale),
  });
  assert.equal(r.status, 422);
  const done = once(proc, 'exit');
  proc.kill('SIGTERM');
  assert.equal((await done)[0], 0);
  assert.ok(!existsSync(join(cwd, 'signal-mirror.journal.jsonl.lock')));
});
test('successful CLI plan and run use public depth and resume from disk', async (t) => {
  const { createServer } = await import('node:http');
  const { cwd } = fixture(t);
  const server = createServer((req, res) => {
    const data = req.url.includes('exchangeInfo')
      ? {
          symbols: [
            {
              symbol: 'ETHUSDT',
              status: 'TRADING',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' },
                { filterType: 'NOTIONAL', minNotional: '1' },
              ],
            },
          ],
        }
      : req.url.includes('depth')
        ? { asks: [['10', '50']], bids: [['10', '50']] }
        : { symbol: 'ETHUSDT', price: '10' };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => server.close(r)));
  const preload = join(cwd, 'redirect.mjs');
  writeFileSync(
    preload,
    `
    import https from 'node:https';
    import http from 'node:http';
    import assert from 'node:assert/strict';
    https.request=(options,cb)=>{
      assert.equal(options.method,'GET');
      assert.ok(options.path.startsWith('/api/v3/'));
      return http.request({...options,protocol:'http:',hostname:'127.0.0.1',port:${server.address().port},agent:false},cb);
    };
  `,
  );
  async function invoke(cmd) {
    const proc = spawn(
      process.execPath,
      ['--import', preload, cli, cmd, '--signals', '-', '--targets', 'binance:spot:fixed=10'],
      {
        cwd,
        env: { ...process.env, NO_PROXY: '*' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const result = [];
    proc.stdout.on('data', (chunk) => result.push(chunk));
    proc.stdin.end(
      JSON.stringify({
        ...stale,
        signalId: 'fresh',
        timestamp: Date.now(),
        symbol: 'ETH/USDT',
        side: 'buy',
        price: '10',
      }),
    );
    const [exit] = await once(proc, 'exit');
    assert.equal(exit, 0);
    return JSON.parse(Buffer.concat(result).toString()).results[0];
  }
  assert.equal((await invoke('plan')).status, 'planned');
  assert.equal((await invoke('run')).status, 'simulated');
  assert.equal((await invoke('run')).status, 'skipped');
});
