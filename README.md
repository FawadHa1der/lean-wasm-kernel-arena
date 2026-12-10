# Lean Kernel Arena — Wasm64 Browser Edition

An interactive, client-side WebAssembly workbench for the [Lean Kernel Arena](https://arena.lean-lang.org/) (`leanprover/lean-kernel-arena`). It pulls live metadata and the 238-proof conformance suite from the Arena, audits all 41 checkers for WebAssembly / Memory64 feasibility, and executes **four independent Rust Lean 4 kernels compiled to real `wasm64-unknown-unknown` (WebAssembly 3.0 Memory64)** — with automatic `wasm32` fallback — directly inside parallel browser Web Workers.

**Live Site (GitHub Pages):** `https://fawadha1der.github.io/lean-wasm-kernel-arena/`

## Live In-Browser Checkers (Zero Upstream Patches)

| Checker | Architecture | `wasm64` Size | `wasm32` Size | Notes |
| :--- | :--- | ---: | ---: | :--- |
| **`sieve`** (`fast-lean-kernel`) | `#![forbid(unsafe_code)]`, explicit-stack iterative NbE | 1.5 MB | 1.4 MB | Immune to browser native call-stack overflow; 100% parity (30/30) across the sample suite including `init-prelude` & `perf/`. |
| **`kefir`** | Streaming Rust checker, built-in `#[cfg(target_family = "wasm")]` | 2.8 MB | 2.6 MB | Lowest native/Wasm memory footprint in the Arena; requires raised linear shadow stack (`-zstack-size=32 MiB`). |
| **`con-ron`** | Formally verified Rust core (Aeneas / `con-leche`) | 2.0 MB | 1.9 MB | Zero external crate deps; runs `--verified` mode via a thin in-memory `CheckerIo` adapter with iterative pin decoding. |
| **`nanoda`** | Classic independent Rust Lean 4 kernel | 808 KB | 761 KB | Runs via `check_all_declars_serial()` with panic-hook diagnostic capture. |

Plus a **Bring Your Own `.wasm` Checker** dropzone supporting both standard `wasm32-wasip1` CLI binaries (in-memory WASI Preview 1 shim) and our 5-export `wasm64`/`wasm32` FFI ABI.

## Empirical `wasm64` Learnings

1. **LLVM `wasm64-unknown-unknown` emits `table64` alongside `memory64`:** Older engines with partial Memory64 (such as Node.js v22 / V8 12.4) reject 64-bit indirect function tables (`invalid table elements limits flags`). Full WebAssembly 3.0 browsers (Chrome 133+, Firefox 134+) and Node.js 24+ execute them natively; our capability probe (`web/src/runtime/capabilities.ts`) validates **both** `memory64` and `table64` before selecting `wasm64`.
2. **Default 1 MiB Wasm linear shadow stack breaks recursive/large-frame checkers:** `wasm-ld` defaults to a 1 MiB shadow stack placed at address 0. Without `-C link-arg=-zstack-size=33554432` (32 MiB), `con-ron` and `kefir` underflow below address 0 with `RuntimeError: memory access out of bounds`.
3. **Aeneas recursive startup & Wasm `+tail-call`:** `con-ron-core`'s embedded `PINS_TEXT` decoder (`pins_decode::run_records`) recurses ~26,512 frames deep by value over `Tables` (whose `Drop` glue prevents LLVM from lowering to `return_call` even with `+tail-call`). Driving that single startup pass iteratively in `wasm-wrappers/con-ron-wasm/src/lib.rs` lifts `con-ron` from 4/30 to 26/30 CI parity with zero upstream patches.
4. **Browser native call stack is still unconfigurable:** Even with Memory64 lifting linear memory up to 16 GiB, browsers cap Web Worker native call stacks (~1–8 MiB). Deep recursion tests like `perf/church-numerals` hit `RangeError: Maximum call stack size exceeded` in recursive kernels (`nanoda`, `kefir`, `con-ron`), whereas iterative explicit-stack kernels (`sieve`) sail through cleanly.
5. **Minimal binary overhead for `wasm64`:** Across all four checkers, `wasm64-unknown-unknown` binaries are only **5–7% larger** than `wasm32-unknown-unknown`.

## Quick Start

```bash
# 1. Sync Arena metadata (41 checkers, 278 tests) and extract 238 runnable tests
python3 scripts/sync-arena-data.py

# 2. Clone pinned Tier-1 checkers and rebuild all wasm64 + wasm32 binaries
python3 scripts/clone-checkers.py
./scripts/build-wasm.sh

# 3. Run the web app locally
npm --prefix web install
npm --prefix web run dev
```

## Testing & CI Pipeline

- **Web lint, unit tests, and build:**
  ```bash
  npm --prefix web run lint
  npm --prefix web test
  npm --prefix web run build
  ```
- **Strict Wasm parity tests (Node 24+ supports both `wasm64` and `wasm32`; Node 22 supports `wasm32`):**
  ```bash
  node scripts/verify-wasm64.mjs --arch=wasm64 --limit=30 --strict
  node scripts/verify-wasm64.mjs --arch=wasm32 --limit=30 --strict
  ```
- **Headless Chromium Wasm64 E2E test:**
  ```bash
  node scripts/e2e-browser.mjs
  ```

### GitHub Actions Workflows

- **[`.github/workflows/ci.yml`](.github/workflows/ci.yml)** (`pull_request` / manual): Runs `oxlint`, Vitest unit tests, TypeScript/Vite build, dual `wasm64` + `wasm32` Rust builds, Node 24 strict `wasm64` & `wasm32` parity tests, and Playwright Chromium `wasm64` E2E verification.
- **[`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)** (`push` to `main` / weekly Monday sync / manual): Runs the full build + test + Chromium E2E suite once, then deploys `web/dist` (~69 MB, 252 files) directly to **GitHub Pages** with zero secrets required.

## Deployment (GitHub Pages)

1. In your repository on GitHub, open **Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Every push to `main` (and the weekly Monday sync) builds all `wasm64` + `wasm32` checkers, verifies parity + Chromium E2E, and publishes to `https://fawadha1der.github.io/lean-wasm-kernel-arena/`.

> **Note on Hosting & Headers:** Because each checker runs as a single-threaded `wasm64`/`wasm32` module inside its own parallel Web Worker, this site does **not** require `SharedArrayBuffer` or custom `COOP`/`COEP` headers — so GitHub Pages supports Memory64, SIMD128, Web Workers, and live CORS sync from `arena.lean-lang.org` out of the box. (`web/public/_headers` is still retained if you ever want to deploy `web/dist` to Cloudflare Pages with `COOP`/`COEP` enabled.)
