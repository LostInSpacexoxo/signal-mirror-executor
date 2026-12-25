#!/usr/bin/env node
import { once } from 'node:events';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { createSession, defaultJournal, safeMessage, consent } from './executor.js';
import { check, exchanges, InputError, type Limits } from './model.js';
import { status } from './journal.js';
import { readSignals } from './signals.js';
import { webhook } from './webhook.js';
import { feeNotice } from './venues/index.js';

const common = [
  'targets',
  'max-notional-usd',
  'max-total-notional-usd',
  'max-slippage-bps',
  'max-open-orders',
  'max-signal-age-ms',
];
const writes = ['live', 'confirm-live', 'journal'];
const flags: Record<string, string[]> = {
  validate: ['signals'],
  plan: ['signals', ...common],
  run: ['signals', ...common, ...writes],
  serve: ['host', 'port', ...common, ...writes],
  status: ['journal'],
  cancel: writes,
};
const help = {
  name: 'signal-mirror-executor',
  version: '0.1.0',
  commands: flags,
  exchanges,
  signals: 'JSONL file path or - for stdin',
  targets: 'exchange:spot|linear[:fixed=N|qty=N|notional=N|percent=N],...',
  defaults: {
    dryRun: true,
    journal: defaultJournal,
    maxNotionalUsd: 100,
    maxTotalNotionalUsd: 500,
    maxSlippageBps: 50,
    maxOpenOrders: 10,
    maxSignalAgeMs: 60000,
  },
  hyperliquid: feeNotice,
};
async function print(data: unknown) {
  if (!process.stdout.write(JSON.stringify(data) + '\n')) await once(process.stdout, 'drain');
}
async function main(args: string[]) {
  if (!args.length || args.includes('--help') || args.includes('-h')) return print(help);
  if (args.length === 1 && args[0] === '--version') return print({ version: '0.1.0' });
  const [cmd, ...rest] = args;
  check(Object.hasOwn(flags, cmd), 'Unknown command');
  const options: NonNullable<ParseArgsConfig['options']> = {};
  for (const name of flags[cmd])
    options[name] = { type: ['live', 'confirm-live'].includes(name) ? 'boolean' : 'string' };
  let values;
  try {
    values = parseArgs({ args: rest, options, strict: true }).values;
  } catch {
    throw new InputError('Invalid command options');
  }
  const string = (name: string, fallback = '') => String(values[name] ?? fallback);
  const live = consent(values.live === true, values['confirm-live'] === true);
  const journal = string('journal', defaultJournal);
  if (cmd === 'status') return print(status(journal));
  const signals = string('signals');
  if (['validate', 'run', 'plan'].includes(cmd)) check(signals, 'Missing --signals');
  const targets = string('targets');
  if (['run', 'plan', 'serve'].includes(cmd)) check(targets, 'Missing --targets');
  const caps: Partial<Limits> = {};
  if (values['max-notional-usd'] !== undefined) caps.maxNotionalUsd = string('max-notional-usd');
  if (values['max-total-notional-usd'] !== undefined)
    caps.maxTotalNotionalUsd = string('max-total-notional-usd');
  if (values['max-slippage-bps'] !== undefined) caps.maxSlippageBps = string('max-slippage-bps');
  if (values['max-open-orders'] !== undefined)
    caps.maxOpenOrders = Number(string('max-open-orders'));
  if (values['max-signal-age-ms'] !== undefined)
    caps.maxSignalAgeMs = Number(string('max-signal-age-ms'));
  if (live && targets.split(',').some((t) => t.startsWith('hyperliquid:')))
    await print({ notice: feeNotice });
  const session =
    cmd === 'validate'
      ? undefined
      : createSession(
          { targets, journal, live, confirmLive: live, caps },
          cmd === 'plan' ? 'plan' : cmd === 'cancel' ? 'cancel' : 'run',
        );
  try {
    if (cmd === 'cancel') {
      if (session!.notice) await print({ notice: session!.notice });
      const results = await session!.cancel();
      if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
      return print({ results });
    }
    if (cmd === 'serve') {
      const host = string('host', '127.0.0.1'),
        port = Number(string('port', '8080'));
      check(['127.0.0.1', '::1'].includes(host), 'Host must be a loopback address');
      check(Number.isInteger(port) && port >= 0 && port <= 65535, 'Invalid port');
      const server = webhook(process.env.SIGNAL_MIRROR_SECRET ?? '', (s, k) =>
        session!.execute(s, k),
      );
      const onStop = () => server.close();
      process.once('SIGINT', onStop);
      process.once('SIGTERM', onStop);
      try {
        server.listen(port, host);
        await once(server, 'listening');
        const closed = once(server, 'close');
        await print({ listening: server.address(), live });
        await closed;
      } finally {
        process.off('SIGINT', onStop);
        process.off('SIGTERM', onStop);
      }
      return;
    }
    let valid = 0,
      invalid = 0;
    for await (const row of readSignals(signals)) {
      if (!row.signal) {
        invalid++;
        process.exitCode = 1;
        await print({ line: row.line, error: row.error });
        continue;
      }
      valid++;
      if (session) {
        const results = await session.execute(row.signal);
        if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
        await print({ line: row.line, results });
      }
    }
    if (cmd === 'validate') await print({ valid, invalid });
  } finally {
    await session?.close();
  }
}
main(process.argv.slice(2)).catch(async (e) => {
  process.exitCode = 1;
  await print({ error: safeMessage(e) });
});
