import type { BrowserCapabilities } from '../types';

/**
 * Empirically probes the browser's WebAssembly 3.0 features (Memory64, SIMD128, WasmGC)
 * using minimal valid binary modules and Memory descriptors.
 */
export function detectBrowserCapabilities(): BrowserCapabilities {
  let memory64 = false;
  try {
    // WebAssembly 3.0 Memory64 + Table64 probe:
    // LLVM/Rust wasm64-unknown-unknown emits 64-bit tables (table64, flags=0x04)
    // alongside 64-bit memories. Engines with partial pre-3.0 memory64 (like Node 22)
    // reject table64; validating both ensures clean auto-fallback to wasm32.
    const mem = new (WebAssembly.Memory as unknown as new (desc: Record<string, unknown>) => WebAssembly.Memory)({
      initial: 1n,
      maximum: 2n,
      address: 'i64',
    });
    // Minimal valid wasm64 module with:
    //   table section (id=4): 1 funcref table, flags=0x04 (i64), min=1
    //   memory section (id=5): 1 memory, flags=0x04 (i64), min=1
    const mod = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x04, 0x04, 0x01, 0x70, 0x04, 0x01,
      0x05, 0x03, 0x01, 0x04, 0x01,
    ]);
    memory64 = Boolean(mem) && WebAssembly.validate(mod);
  } catch {
    memory64 = false;
  }

  let simd128 = false;
  try {
    // Minimal valid module containing v128.const
    const mod = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
      0x03, 0x02, 0x01, 0x00,
      0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0b,
    ]);
    simd128 = WebAssembly.validate(mod);
  } catch {
    simd128 = false;
  }

  let wasmGC = false;
  try {
    // Minimal valid WasmGC module defining an empty struct type
    const mod = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x04, 0x01, 0x5f, 0x00,
    ]);
    wasmGC = WebAssembly.validate(mod);
  } catch {
    wasmGC = false;
  }

  return {
    memory64,
    simd128,
    wasmGC,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    hardwareConcurrency: navigator.hardwareConcurrency || 4,
  };
}
