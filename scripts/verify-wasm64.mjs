#!/usr/bin/env node
/**
 * Empirically verifies our compiled wasm64 (Memory64) and wasm32 Lean 4 kernel
 * binaries against the official Lean Kernel Arena test suite and results.json.
 *
 * Usage:
 *   node --experimental-wasm-memory64 scripts/verify-wasm64.mjs [--arch=wasm64|wasm32] [--limit=50]
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'web', 'public');
const catalog = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'arena-catalog.json'), 'utf8'));

const args = process.argv.slice(2);
const arch = (args.find((a) => a.startsWith('--arch='))?.split('=')[1] || 'wasm64');
const limitArg = args.find((a) => a.startsWith('--limit='))?.split('=')[1];
const limit = limitArg ? Number(limitArg) : 30;
const is64 = arch === 'wasm64';

const CHECKERS = [
  { id: 'sieve', file: `sieve.${arch}.wasm`, panicIsReject: false },
  { id: 'kefir', file: `kefir.${arch}.wasm`, panicIsReject: false },
  { id: 'con-ron', file: `con-ron.${arch}.wasm`, panicIsReject: false },
  { id: 'nanoda', file: `nanoda.${arch}.wasm`, panicIsReject: true },
];

const decoder = new TextDecoder('utf-8', { fatal: false });

function runWasm(mod, inputBytes, panicIsReject) {
  const t0 = performance.now();
  const instance = new WebAssembly.Instance(mod, {});
  const exp = instance.exports;
  const toUsize = (n) => (is64 ? BigInt(n) : n);
  const ptr = exp.alloc_input(toUsize(inputBytes.length));
  new Uint8Array(exp.memory.buffer, Number(ptr), inputBytes.length).set(inputBytes);

  const readLog = () => {
    try {
      const lp = Number(exp.last_log_ptr());
      const ll = Number(exp.last_log_len());
      if (ll > 0 && lp + ll <= exp.memory.buffer.byteLength) {
        return decoder.decode(new Uint8Array(exp.memory.buffer, lp, ll)).trim();
      }
    } catch {}
    return '';
  };

  let status = 'error';
  let log = '';
  try {
    const rc = Number(exp.check_ndjson(ptr, toUsize(inputBytes.length)));
    status = rc === 0 ? 'accepted' : rc === 1 ? 'rejected' : rc === 2 ? 'declined' : 'error';
    log = readLog();
  } catch (err) {
    log = readLog();
    const msg = String(err);
    if (err instanceof RangeError || msg.toLowerCase().includes('call stack')) {
      status = 'stack_overflow';
      log = `${log} (${msg})`.trim();
    } else if (panicIsReject && log.startsWith('NANODA_PANIC:')) {
      status = 'rejected';
    } else {
      status = 'error';
      log = `${log} (${msg})`.trim();
    }
  }
  const peakMem = exp.memory.buffer.byteLength;
  return { status, durationMs: performance.now() - t0, peakMem, log };
}

// Pick a representative mix: bugs, tutorial, other, and init-prelude
const runnable = catalog.tests.filter((t) => t.runnable);
const sample = [
  ...runnable.filter((t) => t.group === 'bugs').slice(0, 12),
  ...runnable.filter((t) => t.group === 'other').slice(0, 5),
  ...runnable.filter((t) => t.group === 'tutorial').slice(0, 8),
  ...runnable.filter((t) => t.name === 'init-prelude'),
  ...runnable.filter((t) => t.group === 'perf').slice(0, 4),
].slice(0, limit);

console.log(`Verifying ${CHECKERS.length} checkers (${arch}) across ${sample.length} Arena proofs...\n`);

for (const c of CHECKERS) {
  const wasmPath = path.join(PUBLIC_DIR, 'wasm', c.file);
  if (!fs.existsSync(wasmPath)) {
    console.log(`[SKIP] ${c.id}: ${c.file} not found`);
    continue;
  }
  const wasmBytes = fs.readFileSync(wasmPath);
  const mod = new WebAssembly.Module(wasmBytes);
  let matched = 0;
  let total = 0;
  let totalMs = 0;
  let maxMem = 0;
  const diffs = [];

  for (const t of sample) {
    const inputBytes = fs.readFileSync(path.join(PUBLIC_DIR, t.url));
    const res = runWasm(mod, inputBytes, c.panicIsReject);
    total++;
    totalMs += res.durationMs;
    maxMem = Math.max(maxMem, res.peakMem);

    const ciStatus = t.baseline?.[c.id]?.status;
    if (ciStatus === res.status) {
      matched++;
    } else {
      diffs.push(`  ${t.name}: wasm=${res.status} vs CI=${ciStatus ?? 'n/a'} (${res.log.slice(0, 90)})`);
    }
  }
  console.log(
    `${c.id.padEnd(10)} | ${(wasmBytes.length / 1024).toFixed(0).padStart(4)} KB | ` +
    `CI parity: ${matched}/${total} | total=${totalMs.toFixed(0)} ms | maxMem=${(maxMem / 1048576).toFixed(1)} MiB`,
  );
  for (const d of diffs) console.log(d);
}
