import { useRef, useState } from 'react';
import type { BuiltinWasmChecker, WasmArch } from '../types';
import { formatBytes } from '../checkers';

interface LearningsByoProps {
  customCheckers: BuiltinWasmChecker[];
  onAddCustomChecker: (checker: BuiltinWasmChecker) => void;
  onRemoveCustomChecker: (id: string) => void;
}

export function LearningsByo({
  customCheckers,
  onAddCustomChecker,
  onRemoveCustomChecker,
}: LearningsByoProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [arch, setArch] = useState<WasmArch>('wasi32');
  const [statusMsg, setStatusMsg] = useState<string>('');

  const handleFile = async (file: File) => {
    const buf = new Uint8Array(await file.arrayBuffer());
    const id = `byo-${file.name.replace(/\.wasm$/i, '').replace(/[^a-zA-Z0-9_-]/g, '-')}-${Date.now().toString(36).slice(-4)}`;
    const checker: BuiltinWasmChecker = {
      id,
      displayName: file.name,
      language: arch === 'wasi32' ? 'BYO WASI' : `BYO ${arch}`,
      tagline: `Local user module (${formatBytes(buf.length)})`,
      isCustom: true,
      customBytes: buf,
      customArch: arch,
    };
    onAddCustomChecker(checker);
    setStatusMsg(`Loaded ${file.name} (${formatBytes(buf.length)}) as ${arch}. Switch to Interactive Runner to execute it against any Arena proof.`);
  };

  return (
    <div className="stage-stack">
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Bring Your Own Wasm Checker (Sandboxed Browser Conformance Harness)</h2>
        </div>
        <div className="panel-body">
          <p className="proof-desc" style={{ marginBottom: 14 }}>
            Drop any locally compiled Lean 4 checker <code>.wasm</code> binary to test it against all 238 bundled
            Arena proofs right inside a sandboxed Web Worker. Supports standard <code>wasm32-wasip1</code> CLI binaries
            (reads <code>/in/input.ndjson</code>, <code>$IN</code>, or stdin; exit <code>0</code>=accept,{' '}
            <code>1</code>=reject, <code>2</code>=decline) as well as our <code>wasm64</code>/<code>wasm32</code>{' '}
            in-memory FFI ABI (<code>alloc_input</code>, <code>check_ndjson</code>, <code>last_log_ptr/len</code>).
          </p>

          <div className="action-group" style={{ marginBottom: 12 }}>
            <label className="mono" style={{ fontSize: 12 }}>
              ABI Mode:
            </label>
            <select
              className="arch-select"
              value={arch}
              onChange={(e) => setArch(e.target.value as WasmArch)}
            >
              <option value="wasi32">wasm32-wasip1 (Standard WASI CLI)</option>
              <option value="wasm64">wasm64-unknown-unknown (Memory64 FFI ABI)</option>
              <option value="wasm32">wasm32-unknown-unknown (32-bit FFI ABI)</option>
            </select>
          </div>

          <div
            className="dropzone"
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
          >
            <input
              ref={fileRef}
              type="file"
              accept=".wasm"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
              }}
            />
            <strong>Click or drag a .wasm checker binary here</strong>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 4 }}>
              Runs 100% client-side in an isolated Web Worker — nothing is uploaded to any server.
            </div>
          </div>

          {statusMsg && (
            <div className="notice info" style={{ marginTop: 12 }}>
              {statusMsg}
            </div>
          )}

          {customCheckers.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="stat-label" style={{ marginBottom: 6 }}>
                Loaded Custom Checkers
              </div>
              <div className="checker-selector">
                {customCheckers.map((c) => (
                  <div key={c.id} className="checker-toggle checked">
                    <span className="mono">{c.displayName}</span>
                    <span className="badge badge-accent">{c.customArch}</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onRemoveCustomChecker(c.id)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Empirical Wasm64 Learnings from Building This Site</h2>
        </div>
        <div className="panel-body">
          <div className="findings-grid">
            <div className="finding-card">
              <h3>1. Zero-Patch Rust → wasm64 Works Today</h3>
              <p>
                Using Rust nightly <code>-Z build-std=std,panic_abort --target wasm64-unknown-unknown</code>, four
                completely independent Arena kernels — <strong>sieve</strong> (1.5 MB), <strong>kefir</strong> (2.8
                MB), formally verified <strong>con-ron</strong> (2.0 MB), and <strong>nanoda</strong> (808 KB) —
                compiled directly to real Memory64 modules with zero modifications to their upstream repositories.
              </p>
            </div>

            <div className="finding-card">
              <h3>2. "Has an LLVM Backend" ≠ Compiles to Wasm64</h3>
              <p>
                Even among Rust LLVM checkers, <strong>gruszka</strong> calls raw <code>extern "C" fn mmap</code>,{' '}
                <strong>nano-lean / sokonanoda / mathgraph</strong> hard-require <code>mimalloc</code> +{' '}
                <code>memmap2</code>, and <strong>nanobruijn / nanoclo</strong> depend on native assembly stack-switching
                (<code>stacker/psm</code>). Meanwhile, non-LLVM checkers like <strong>pestka-wasm</strong> (Aver WasmGC)
                and <strong>evmlean</strong> (JS EVM) are more browser-ready than Julia or Fortran.
              </p>
            </div>

            <div className="finding-card">
              <h3>3. LLVM wasm64 Emits table64 + Needs 32 MiB Shadow Stack</h3>
              <p>
                Two immediate surprises from real builds: first, Rust/LLVM <code>wasm64-unknown-unknown</code> emits{' '}
                <strong>64-bit indirect tables (<code>table64</code>)</strong> alongside <code>memory64</code>, which
                older partial-Memory64 engines (like Node 22) reject — so our capability detector probes both. Second,{' '}
                <code>wasm-ld</code> defaults to a 1 MiB shadow stack at address 0, causing <code>con-ron</code> and{' '}
                <code>kefir</code> to trap with <code>memory access out of bounds</code> until linked with{' '}
                <code>-zstack-size=33554432</code> (32 MiB).
              </p>
            </div>

            <div className="finding-card">
              <h3>4. The Browser Wall Is Native Call Stack, Not Just RAM</h3>
              <p>
                Memory64 lifts linear memory up to 16 GiB (Chrome 133+ &amp; Firefox 134+) with only +5–7% binary size
                overhead, yet browsers still enforce a fixed ~1–8 MiB Web Worker native call stack. Deeply recursive
                stress tests (<code>perf/church-numerals</code>) hit <code>RangeError: Maximum call stack size exceeded</code>{' '}
                in recursive kernels (<code>nanoda</code>, <code>kefir</code>), while iterative explicit-stack kernels (
                <strong>sieve</strong>) achieve 100% parity cleanly.
              </p>
            </div>

            <div className="finding-card">
              <h3>5. Where a Wasm64 Arena Actually Wins</h3>
              <p>
                Benchmarking 5.9 GB Mathlib NDJSON inside a browser tab is impractical and less reproducible than CI
                instruction counts. Instead, the sweet spot is <strong>interactive differential testing</strong>: all
                238 non-corpus Arena tests (8.4 MB total) + live NDJSON mutation + side-by-side diagnostics + BYO WASI
                conformance testing with zero install and zero server trust.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
