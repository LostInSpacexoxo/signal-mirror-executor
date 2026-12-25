import { createReadStream } from 'node:fs';
import { parseSignal, type Signal, InputError } from './model.js';
import { bodyLimit } from './webhook.js';
export async function* readSignals(
  path: string,
): AsyncGenerator<{ line: number; signal?: Signal; error?: string }> {
  const stream = path === '-' ? process.stdin : createReadStream(path);
  let line = 0,
    bytes = 0,
    chunks: Buffer[] = [];
  function append(piece: Buffer) {
    bytes += piece.length;
    if (bytes <= bodyLimit) chunks.push(piece);
  }
  function finish() {
    line++;
    const raw =
      bytes <= bodyLimit ? Buffer.concat(chunks, bytes).toString('utf8').trim() : undefined;
    chunks = [];
    bytes = 0;
    if (raw === undefined) return { line, error: 'Line too large' };
    if (!raw) return;
    try {
      return { line, signal: parseSignal(JSON.parse(raw)) };
    } catch (e) {
      return { line, error: e instanceof InputError ? e.message : 'Invalid JSON' };
    }
  }
  for await (const chunk of stream) {
    const data = Buffer.from(chunk);
    let start = 0,
      end: number;
    while ((end = data.indexOf(10, start)) !== -1) {
      append(data.subarray(start, end));
      const row = finish();
      if (row) yield row;
      start = end + 1;
    }
    append(data.subarray(start));
  }
  if (bytes) {
    const row = finish();
    if (row) yield row;
  }
}
