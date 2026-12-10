export type WasmTier = 'runnable' | 'alias-runnable' | 'patchable' | 'heavy' | 'non-wasm';

export interface CheckerStats {
  rejectOk: number;
  rejectWrong: number;
  acceptOk: number;
  acceptWrong: number;
  declined: number;
  mathlibWallSec: number | null;
  mathlibRssBytes: number | null;
  preludeWallSec: number | null;
}

export interface CheckerWasmMeta {
  tier: WasmTier;
  wasmTarget: string;
  supportsWasm64: boolean;
  notes: string;
}

export interface ArenaChecker {
  name: string;
  language: string;
  version: string;
  url: string;
  rev: string;
  commitDate: string;
  threads: number;
  description: string;
  stats: CheckerStats;
  wasm: CheckerWasmMeta;
}

export interface BaselineResult {
  status: string;
  correctness: string;
  wall_time: number | null;
  max_rss: number | null;
}

export interface ArenaTest {
  name: string;
  group: string;
  outcome: 'accept' | 'reject' | 'either';
  size: number;
  sizeStr: string;
  lines: number;
  leanVersion: string;
  exportVersion: string;
  description: string;
  runnable: boolean;
  url: string | null;
  runnableReason: string;
  baseline: Record<string, BaselineResult>;
}

export interface ArenaCatalog {
  meta: {
    source: string;
    arenaMeta: Record<string, unknown>;
    totalCheckers: number;
    totalTests: number;
    runnableTests: number;
  };
  checkers: ArenaChecker[];
  tests: ArenaTest[];
}

export type WasmArch = 'wasm64' | 'wasm32' | 'wasi32';

export interface BuiltinWasmChecker {
  id: string;
  displayName: string;
  language: string;
  tagline: string;
  wasm64Url?: string;
  wasm32Url?: string;
  wasm64SizeBytes?: number;
  wasm32SizeBytes?: number;
  /** True when the checker signals rejection via panic-abort (e.g. nanoda) */
  panicIsReject?: boolean;
  isCustom?: boolean;
  customBytes?: Uint8Array;
  customArch?: WasmArch;
}

export type RunStatus =
  | 'idle'
  | 'running'
  | 'accepted'
  | 'rejected'
  | 'declined'
  | 'stack_overflow'
  | 'oom'
  | 'timeout'
  | 'error';

export interface CheckerRunResult {
  checkerId: string;
  testName: string;
  status: RunStatus;
  exitCode: number | null;
  durationMs: number;
  peakMemoryBytes: number;
  archUsed: WasmArch;
  log: string;
}

export interface BrowserCapabilities {
  memory64: boolean;
  simd128: boolean;
  wasmGC: boolean;
  sharedArrayBuffer: boolean;
  hardwareConcurrency: number;
}
