import type { BuiltinWasmChecker } from './types';

export const BUILTIN_WASM_CHECKERS: BuiltinWasmChecker[] = [
  {
    id: 'sieve',
    displayName: 'sieve',
    language: 'Rust',
    tagline: 'Zero-unsafe iterative NbE (immune to browser call-stack overflow)',
    wasm64Url: 'wasm/sieve.wasm64.wasm',
    wasm32Url: 'wasm/sieve.wasm32.wasm',
    panicIsReject: false,
  },
  {
    id: 'kefir',
    displayName: 'kefir',
    language: 'Rust',
    tagline: 'Low-memory streaming Rust kernel (built-in Wasm path)',
    wasm64Url: 'wasm/kefir.wasm64.wasm',
    wasm32Url: 'wasm/kefir.wasm32.wasm',
    panicIsReject: false,
  },
  {
    id: 'con-ron',
    displayName: 'con-ron',
    language: 'Rust (Verified)',
    tagline: 'Formally verified Rust core (Aeneas / con-leche) in --verified mode',
    wasm64Url: 'wasm/con-ron.wasm64.wasm',
    wasm32Url: 'wasm/con-ron.wasm32.wasm',
    panicIsReject: false,
  },
  {
    id: 'nanoda',
    displayName: 'nanoda',
    language: 'Rust',
    tagline: 'Classic independent Rust Lean 4 kernel (serial mode)',
    wasm64Url: 'wasm/nanoda.wasm64.wasm',
    wasm32Url: 'wasm/nanoda.wasm32.wasm',
    panicIsReject: true,
  },
];

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(1)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${(ms / 60_000).toFixed(2)} min`;
}
