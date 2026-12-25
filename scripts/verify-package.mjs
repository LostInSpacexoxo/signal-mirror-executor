import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'mirror-package-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (bin, args, cwd) =>
  execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
try {
  const packed = JSON.parse(
    run(npm, ['pack', '--json', '--silent', '--pack-destination', dir], root),
  );
  const archive = join(dir, packed[0].filename);
  const files = run('tar', ['-tzf', archive], dir).split('\n');
  const required = new Set([
    'package/README.md',
    'package/LICENSE',
    'package/package.json',
    'package/dist/cli.js',
    'package/dist/index.js',
    'package/dist/index.d.ts',
  ]);
  const secretPattern =
    /-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_)[a-zA-Z0-9_]{20,}|AKIA[A-Z0-9]{16}|(?:sk_live_|xox[baprs]-)[a-zA-Z0-9-]{12,}/;
  const machinePath = /(?:^|[\s"'(=])\/(?:workspace|home|Users)\//;
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:README\.md|LICENSE|package\.json|dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:js|d\.ts))$/,
    );
    required.delete(file);
    const content = run('tar', ['-xOzf', archive, file], dir);
    assert.ok(
      !secretPattern.test(content) && !machinePath.test(content),
      'Unexpected private material in ' + file,
    );
  }
  assert.equal(required.size, 0);
  const consumer = join(dir, 'consumer');
  mkdirSync(consumer);
  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({ name: 'package-smoke', version: '1.0.0', private: true, type: 'module' }),
  );
  run(npm, ['install', '--no-audit', '--no-fund', archive], consumer);
  const bin = join(
    consumer,
    'node_modules',
    '.bin',
    'signal-mirror-executor' + (process.platform === 'win32' ? '.cmd' : ''),
  );
  assert.equal(JSON.parse(run(bin, ['--version'], consumer)).version, '0.1.0');
  assert.ok(JSON.parse(run(bin, ['--help'], consumer)).commands.serve);
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {createSession,parseTargets} from 'signal-mirror-executor'; if(typeof createSession!=='function'||parseTargets('kraken:spot').length!==1)process.exit(1)",
    ],
    consumer,
  );
  console.log(
    JSON.stringify({ ok: true, version: '0.1.0', files: files.length, cli: true, esm: true }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
