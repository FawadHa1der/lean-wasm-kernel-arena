import type { BuiltinWasmChecker, CheckerRunResult, WasmArch } from '../types';
import CheckerWorker from './checker-worker?worker';

const wasmCache = new Map<string, ArrayBuffer>();
const testCache = new Map<string, Uint8Array>();

export async function fetchWasmBinary(url: string): Promise<ArrayBuffer> {
  const hit = wasmCache.get(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch Wasm module ${url}: HTTP ${res.status}`);
  }
  const buf = await res.arrayBuffer();
  wasmCache.set(url, buf);
  return buf;
}

export async function fetchTestBytes(url: string): Promise<Uint8Array> {
  const hit = testCache.get(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch test ${url}: HTTP ${res.status}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  testCache.set(url, bytes);
  return bytes;
}

export function resolveArch(
  checker: BuiltinWasmChecker,
  preferredMode: 'auto' | 'wasm64' | 'wasm32',
  browserSupportsMemory64: boolean,
): { arch: WasmArch; url?: string } {
  if (checker.isCustom) {
    return { arch: checker.customArch || 'wasm64' };
  }
  if (preferredMode === 'wasm64' && checker.wasm64Url) {
    return { arch: 'wasm64', url: checker.wasm64Url };
  }
  if (preferredMode === 'wasm32' && checker.wasm32Url) {
    return { arch: 'wasm32', url: checker.wasm32Url };
  }
  // Auto mode: prefer wasm64 when browser supports Memory64
  if (browserSupportsMemory64 && checker.wasm64Url) {
    return { arch: 'wasm64', url: checker.wasm64Url };
  }
  if (checker.wasm32Url) {
    return { arch: 'wasm32', url: checker.wasm32Url };
  }
  if (checker.wasm64Url) {
    return { arch: 'wasm64', url: checker.wasm64Url };
  }
  throw new Error(`No Wasm binary configured for ${checker.id}`);
}

export interface RunOptions {
  checker: BuiltinWasmChecker;
  testName: string;
  inputBytes: Uint8Array;
  preferredMode: 'auto' | 'wasm64' | 'wasm32';
  browserSupportsMemory64: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}

export async function runCheckerInWorker(opts: RunOptions): Promise<CheckerRunResult> {
  const { checker, testName, inputBytes, preferredMode, browserSupportsMemory64, timeoutMs, signal } = opts;
  const { arch, url } = resolveArch(checker, preferredMode, browserSupportsMemory64);

  let wasmBytes: ArrayBuffer;
  if (checker.isCustom && checker.customBytes) {
    wasmBytes = checker.customBytes.slice().buffer;
  } else if (url) {
    const cached = await fetchWasmBinary(url);
    wasmBytes = cached.slice(0);
  } else {
    throw new Error(`Missing Wasm bytes for ${checker.id}`);
  }

  const inputCopy = inputBytes.slice().buffer;
  const t0 = performance.now();

  return new Promise<CheckerRunResult>((resolve) => {
    const worker = new CheckerWorker();
    let settled = false;

    const finish = (res: CheckerRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      resolve(res);
    };

    const onAbort = () => {
      finish({
        checkerId: checker.id,
        testName,
        status: 'error',
        exitCode: null,
        durationMs: performance.now() - t0,
        peakMemoryBytes: 0,
        archUsed: arch,
        log: 'Cancelled by user.',
      });
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      finish({
        checkerId: checker.id,
        testName,
        status: 'timeout',
        exitCode: null,
        durationMs: timeoutMs,
        peakMemoryBytes: 0,
        archUsed: arch,
        log: `Timed out after ${(timeoutMs / 1000).toFixed(1)}s (Web Worker terminated).`,
      });
    }, timeoutMs);

    worker.onmessage = (ev: MessageEvent<CheckerRunResult>) => {
      finish(ev.data);
    };

    worker.onerror = (ev) => {
      finish({
        checkerId: checker.id,
        testName,
        status: 'error',
        exitCode: 3,
        durationMs: performance.now() - t0,
        peakMemoryBytes: 0,
        archUsed: arch,
        log: `Worker error: ${ev.message || 'unknown error'}`,
      });
    };

    worker.postMessage(
      {
        checkerId: checker.id,
        testName,
        wasmBytes,
        inputBytes: inputCopy,
        arch,
        panicIsReject: checker.panicIsReject,
      },
      [wasmBytes, inputCopy],
    );
  });
}
