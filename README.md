# Lean Kernel Arena — Wasm64 Browser Edition

An interactive, client-side WebAssembly workbench for the [Lean Kernel Arena](https://arena.lean-lang.org/) (`leanprover/lean-kernel-arena`). It pulls live metadata and the 238-proof conformance suite from the Arena, audits all 41 checkers for WebAssembly / Memory64 feasibility, and executes **four independent Rust Lean 4 kernels compiled to real `wasm64-unknown-unknown` (WebAssembly 3.0 Memory64)** — with automatic `wasm32` fallback — directly inside parallel browser Web Workers.

## Live In-Browser Checkers (Zero Upstream Patches)

| Checker | Architecture | `wasm64` Size | `wasm32` Size | Notes |
| :--- | :--- | ---: | ---: | :--- |
| **`sieve`** (`fast-lean-kernel`) | `#![forbid(unsafe_code)]`, explicit-stack iterative NbE | 1.5 MB | 1.4 MB | Immune to browser native call-stack overflow; 100% parity across sample suite including `init-prelude` & `perf/`. |
| **`kefir`** | Streaming Rust checker, built-in `#[cfg(target_family = "wasm")]` | 2.8 MB | 2.6 MB | Lowest native/Wasm memory footprint in the Arena; requires raised linear shadow stack (`-zstack-size=32 MiB`). |
| **`con-ron`** | Formally verified Rust core (Aeneas / `con-leche`) | 2.0 MB | 1.9 MB | Zero external crate deps; runs `--verified` mode via a thin in-memory `CheckerIo` adapter with iterative pin decoding. |
| **`nanoda`** | Classic independent Rust Lean 4 kernel | 808 KB | 761 KB | Runs via `check_all_declars_serial()` with panic-hook diagnostic capture. |

Plus a **Bring Your Own `.wasm` Checker** dropzone supporting both standard `wasm32-wasip1` CLI binaries (in-memory WASI Preview 1 shim) and our 5-export `wasm64`/`wasm32` FFI ABI.

## Empirical `wasm64` Learnings

1. **LLVM `wasm64-unknown-unknown` emits `table64` alongside `memory64`:** Older engines with partial Memory64 (such as Node.js v22 / V8 12.4) reject 64-bit indirect function tables (`invalid table elements limits flags`). Full WebAssembly 3.0 browsers (Chrome 133+, Firefox 134+) and Node.js 24+ execute them natively; our capability probe validates **both** `memory64` and `table64` before selecting `wasm64`.
2. **Default 1 MiB Wasm linear shadow stack breaks recursive/large-frame checkers:** `wasm-ld` defaults to a 1 MiB shadow stack placed at address 0. Without `-C link-arg=-zstack-size=33554432` (32 MiB), `con-ron` and `kefir` underflow below address 0 with `RuntimeError: memory access out of bounds`.
3. **Browser native call stack is still unconfigurable:** Even with Memory64 lifting linear memory up to 16 GiB, browsers cap Web Worker native call stacks (~1–8 MiB). Deep recursion tests like `perf/church-numerals` hit `RangeError: Maximum call stack size exceeded` in recursive kernels (`nanoda`, `kefir`, `con-ron`), whereas iterative explicit-stack kernels (`sieve`) sail through cleanly.
4. **Minimal binary overhead for `wasm64`:** Across all four checkers, `wasm64-unknown-unknown` binaries are only **5–7% larger** than `wasm32-unknown-unknown`.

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

GitHub Actions runs both [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (on every PR & push) and [`.github/workflows/deploy-cloudflare.yml`](.github/workflows/deploy-cloudflare.yml) (on push to `main`, weekly Monday sync, and manual dispatch).

## Cloudflare Pages Deployment

Add the following **Repository Secrets** in GitHub (**Settings → Secrets and variables → Actions**):

| Secret / Variable | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `CLOUDFLARE_API_TOKEN` | Secret | Yes | Cloudflare API token with **Cloudflare Pages → Edit** permission |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | Yes | Your Cloudflare Account ID |
| `CLOUDFLARE_PROJECT_NAME` | Variable | Optional | Target Cloudflare Pages project name (defaults to `lean-wasm-kernel-arena`) |

Once the secrets are added, either push to `main` or manually trigger **Actions → Deploy to Cloudflare Pages → Run workflow**. The workflow automatically syncs `arena.lean-lang.org`, compiles all `wasm64` & `wasm32` checkers, verifies strict parity, and deploys `web/dist` (including [`web/public/_headers`](web/public/_headers) for `application/wasm` & COOP/COEP).
