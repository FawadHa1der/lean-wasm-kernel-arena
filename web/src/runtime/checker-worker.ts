import type { CheckerRunResult, RunStatus, WasmArch } from '../types';
import { createMemoryWasi, WasiExit } from './wasi-shim';

interface WorkerRequest {
  checkerId: string;
  testName: string;
  wasmBytes: ArrayBuffer;
  inputBytes: ArrayBuffer;
  arch: WasmArch;
  panicIsReject?: boolean;
  wasiArgs?: string[];
}

interface AbiExports {
  memory: WebAssembly.Memory;
  alloc_input: (len: number | bigint) => number | bigint;
  free_input: (ptr: number | bigint, len: number | bigint) => void;
  check_ndjson: (ptr: number | bigint, len: number | bigint) => number;
  last_log_ptr: () => number | bigint;
  last_log_len: () => number | bigint;
}

const decoder = new TextDecoder('utf-8', { fatal: false });

function readLastLog(exports: Partial<AbiExports>): string {
  try {
    if (!exports.memory || !exports.last_log_ptr || !exports.last_log_len) return '';
    const ptr = Number(exports.last_log_ptr());
    const len = Number(exports.last_log_len());
    if (!Number.isFinite(ptr) || !Number.isFinite(len) || len <= 0 || ptr + len > exports.memory.buffer.byteLength) {
      return '';
    }
    return decoder.decode(new Uint8Array(exports.memory.buffer, ptr, len)).trim();
  } catch {
    return '';
  }
}

function exitCodeToStatus(code: number): RunStatus {
  if (code === 0) return 'accepted';
  if (code === 1) return 'rejected';
  if (code === 2) return 'declined';
  return 'error';
}

function classifyError(err: unknown, panicLog: string, panicIsReject?: boolean): { status: RunStatus; log: string } {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const combined = panicLog ? `${panicLog}\n(${msg})` : msg;
  const lower = combined.toLowerCase();

  if (err instanceof RangeError || lower.includes('call stack') || lower.includes('stack overflow')) {
    return { status: 'stack_overflow', log: combined };
  }
  if (lower.includes('out of memory') || lower.includes('memory allocation') || lower.includes('oom') || lower.includes('memory.grow')) {
    return { status: 'oom', log: combined };
  }
  if (panicIsReject && panicLog.startsWith('NANODA_PANIC:')) {
    return { status: 'rejected', log: panicLog.replace(/^NANODA_PANIC:\s*/, '') };
  }
  return { status: 'error', log: combined };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { checkerId, testName, wasmBytes, inputBytes, arch, panicIsReject, wasiArgs } = event.data;
  const input = new Uint8Array(inputBytes);
  const t0 = performance.now();

  let status: RunStatus = 'error';
  let exitCode: number | null = null;
  let peakMemoryBytes = 0;
  let log = '';

  try {
    const mod = await WebAssembly.compile(wasmBytes);

    if (arch === 'wasi32') {
      const wasi = createMemoryWasi(
        input,
        wasiArgs && wasiArgs.length > 0 ? wasiArgs : ['checker', '/in/input.ndjson'],
        { IN: '/in/input.ndjson' },
      );
      const instance = await WebAssembly.instantiate(mod, wasi.imports);
      const memory = instance.exports.memory as WebAssembly.Memory | undefined;
      if (memory) {
        wasi.bindMemory(memory);
        peakMemoryBytes = Math.max(peakMemoryBytes, memory.buffer.byteLength);
      }
      const start = instance.exports._start as (() => void) | undefined;
      if (!start) {
        throw new Error('WASI module does not export _start');
      }
      try {
        start();
        exitCode = 0;
        status = 'accepted';
      } catch (e) {
        if (e instanceof WasiExit) {
          exitCode = e.code;
          status = exitCodeToStatus(e.code);
        } else {
          throw e;
        }
      } finally {
        if (memory) {
          peakMemoryBytes = Math.max(peakMemoryBytes, memory.buffer.byteLength);
        }
        log = wasi.getOutput();
      }
    } else {
      // Custom FFI ABI (works identically for wasm64 [i64/BigInt] and wasm32 [i32/number])
      const is64 = arch === 'wasm64';
      const instance = await WebAssembly.instantiate(mod, {});
      const exports = instance.exports as unknown as AbiExports;
      if (!exports.memory || !exports.alloc_input || !exports.check_ndjson) {
        throw new Error('Module does not export required ABI (memory, alloc_input, check_ndjson)');
      }

      const toUsize = (n: number): number | bigint => (is64 ? BigInt(n) : n);
      peakMemoryBytes = Math.max(peakMemoryBytes, exports.memory.buffer.byteLength);

      const ptrRaw = exports.alloc_input(toUsize(input.length));
      const ptrNum = Number(ptrRaw);
      peakMemoryBytes = Math.max(peakMemoryBytes, exports.memory.buffer.byteLength);

      if (input.length > 0) {
        new Uint8Array(exports.memory.buffer, ptrNum, input.length).set(input);
      }

      try {
        const rc = Number(exports.check_ndjson(ptrRaw, toUsize(input.length)));
        exitCode = rc;
        status = exitCodeToStatus(rc);
        log = readLastLog(exports);
      } catch (e) {
        const panicLog = readLastLog(exports);
        const classified = classifyError(e, panicLog, panicIsReject);
        status = classified.status;
        log = classified.log;
        exitCode = status === 'rejected' ? 1 : 3;
      } finally {
        peakMemoryBytes = Math.max(peakMemoryBytes, exports.memory.buffer.byteLength);
        try {
          if (exports.free_input && status !== 'error' && status !== 'stack_overflow' && status !== 'oom') {
            exports.free_input(ptrRaw, toUsize(input.length));
          }
        } catch {
          // Ignore cleanup failure after trap
        }
      }
    }
  } catch (err) {
    const classified = classifyError(err, log, panicIsReject);
    status = classified.status;
    log = classified.log;
  }

  const durationMs = performance.now() - t0;
  const response: CheckerRunResult = {
    checkerId,
    testName,
    status,
    exitCode,
    durationMs,
    peakMemoryBytes,
    archUsed: arch,
    log,
  };
  self.postMessage(response);
};
