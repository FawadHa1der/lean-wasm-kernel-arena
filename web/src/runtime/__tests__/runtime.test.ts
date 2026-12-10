import { describe, expect, it } from 'vitest';
import { detectBrowserCapabilities } from '../capabilities';
import { resolveArch } from '../coordinator';
import type { BuiltinWasmChecker } from '../../types';

const SAMPLE_CHECKER: BuiltinWasmChecker = {
  id: 'sieve',
  displayName: 'sieve',
  language: 'Rust',
  tagline: 'test',
  wasm64Url: 'wasm/sieve.wasm64.wasm',
  wasm32Url: 'wasm/sieve.wasm32.wasm',
};

describe('detectBrowserCapabilities', () => {
  it('returns boolean capability flags without throwing', () => {
    const caps = detectBrowserCapabilities();
    expect(typeof caps.memory64).toBe('boolean');
    expect(typeof caps.simd128).toBe('boolean');
    expect(typeof caps.wasmGC).toBe('boolean');
    expect(typeof caps.sharedArrayBuffer).toBe('boolean');
    expect(caps.hardwareConcurrency).toBeGreaterThanOrEqual(1);
  });
});

describe('resolveArch', () => {
  it('prefers wasm64 in auto mode when browser supports Memory64 + Table64', () => {
    const res = resolveArch(SAMPLE_CHECKER, 'auto', true);
    expect(res).toEqual({ arch: 'wasm64', url: 'wasm/sieve.wasm64.wasm' });
  });

  it('falls back to wasm32 in auto mode when Memory64 is unavailable', () => {
    const res = resolveArch(SAMPLE_CHECKER, 'auto', false);
    expect(res).toEqual({ arch: 'wasm32', url: 'wasm/sieve.wasm32.wasm' });
  });

  it('honors explicit force wasm32 and force wasm64 modes', () => {
    expect(resolveArch(SAMPLE_CHECKER, 'wasm32', true)).toEqual({
      arch: 'wasm32',
      url: 'wasm/sieve.wasm32.wasm',
    });
    expect(resolveArch(SAMPLE_CHECKER, 'wasm64', false)).toEqual({
      arch: 'wasm64',
      url: 'wasm/sieve.wasm64.wasm',
    });
  });

  it('preserves custom BYO checker arch', () => {
    const custom: BuiltinWasmChecker = {
      id: 'byo-1',
      displayName: 'custom.wasm',
      language: 'BYO WASI',
      tagline: 'custom',
      isCustom: true,
      customBytes: new Uint8Array([0, 97, 115, 109]),
      customArch: 'wasi32',
    };
    expect(resolveArch(custom, 'auto', true)).toEqual({ arch: 'wasi32' });
  });
});
