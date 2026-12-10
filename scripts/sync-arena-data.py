#!/usr/bin/env python3
"""
Syncs metadata and runnable test exports from leanprover/lean-kernel-arena
(arena.lean-lang.org) into web/public/ for the Wasm64 Lean Kernel Arena app.
"""
import json
import os
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PUBLIC_DIR = ROOT / "web" / "public"
TESTS_OUT = PUBLIC_DIR / "tests"

RESULTS_URL = "https://arena.lean-lang.org/results.json"
TESTS_URL = "https://arena.lean-lang.org/lean-arena-tests.tar.gz"

# Empirical Wasm64 / Browser feasibility classification for all Arena checkers.
# Updated based on direct compilation experiments in this repository.
WASM_STATUS = {
    "sieve": {
        "tier": "runnable",
        "wasmTarget": "wasm64-unknown-unknown + wasm32-unknown-unknown",
        "supportsWasm64": True,
        "notes": "Zero-patch pure Rust core (#![forbid(unsafe_code)]), explicit-stack iterative NbE (immune to browser call-stack overflow). Ideal wasm64 browser checker.",
    },
    "kefir": {
        "tier": "runnable",
        "wasmTarget": "wasm64-unknown-unknown + wasm32-unknown-unknown",
        "supportsWasm64": True,
        "notes": "Zero-patch Rust crate with built-in #[cfg(target_family = \"wasm\")] streaming path. Lowest native/wasm memory footprint; deep recursive proofs may hit browser worker call-stack cap.",
    },
    "kefir-wasm": {
        "tier": "alias-runnable",
        "wasmTarget": "wasm32-wasip1 (official Arena entry)",
        "supportsWasm64": False,
        "notes": "Official Arena wasm32-wasip1 build of kefir (uses 2 GiB Node worker stack + 256 MiB linear stack in CI). Covered in-browser by our kefir wasm64/wasm32 build.",
    },
    "con-ron": {
        "tier": "runnable",
        "wasmTarget": "wasm64-unknown-unknown + wasm32-unknown-unknown",
        "supportsWasm64": True,
        "notes": "Formally verified Rust core (Aeneas/con-leche) with zero external crate dependencies! Wrapped via a 150-line in-memory CheckerIo shim; runs --verified mode directly in wasm64.",
    },
    "nanoda": {
        "tier": "runnable",
        "wasmTarget": "wasm64-unknown-unknown + wasm32-unknown-unknown",
        "supportsWasm64": True,
        "notes": "Classic independent Rust kernel (zero C deps). Uses check_all_declars_serial() + panic-hook log capture; deeply nested proofs can hit browser native stack limits.",
    },
    "kiota": {
        "tier": "patchable",
        "wasmTarget": "wasm64-unknown-unknown (with mimalloc gated)",
        "supportsWasm64": True,
        "notes": "Pure Rust library (only serde_json), but Cargo.toml unconditionally lists mimalloc for main.rs. Gating mimalloc to non-wasm allows clean wasm64 compilation.",
    },
    "gruszka": {
        "tier": "patchable",
        "wasmTarget": "wasm64 (blocked by raw extern C mmap)",
        "supportsWasm64": False,
        "notes": "mimalloc is optional, but src/env.rs calls raw extern \"C\" fn mmap and gruszka-plain requires susz with the mmap feature. Needs a Vec-backed allocator fallback for wasm.",
    },
    "pestka-wasm": {
        "tier": "patchable",
        "wasmTarget": "wasm-gc (Aver backend)",
        "supportsWasm64": False,
        "notes": "Already ships a 0.6 MB WasmGC binary via Aver (no LLVM), but requires the Susz binary format converter and Aver's wasm-gc JS host shim.",
    },
    "pestka": {
        "tier": "patchable",
        "wasmTarget": "wasm-gc (via pestka-wasm)",
        "supportsWasm64": False,
        "notes": "Aver-to-Rust native build; its Wasm counterpart is pestka-wasm (WasmGC).",
    },
    "evmlean": {
        "tier": "patchable",
        "wasmTarget": "JS EVM (@ethereumjs/vm + Solidity bytecode)",
        "supportsWasm64": False,
        "notes": "Runs Solidity kernel bytecode inside an in-process JS EVM (no LLVM needed). Runs all small/bug/tutorial proofs natively in JS; declines module-scale corpora due to gas budget.",
    },
    "logos-kernel": {
        "tier": "patchable",
        "wasmTarget": "wasm32-unknown-unknown / wasm64",
        "supportsWasm64": True,
        "notes": "Workspace already lists wasm32-unknown-unknown in docs.rs targets; requires wiring its logicaffeine-kernel crate into a browser FFI wrapper.",
    },
    "nano-lean": {
        "tier": "patchable",
        "wasmTarget": "Rust (blocked by mimalloc, memmap2, libc, notify)",
        "supportsWasm64": False,
        "notes": "Top-tier speed, but hard-depends on mimalloc, memmap2, libc, and notify. Needs #[cfg(not(target_family = \"wasm\"))] patches upstream.",
    },
    "sokonanoda": {
        "tier": "patchable",
        "wasmTarget": "Rust (blocked by mimalloc, memmap2, libc)",
        "supportsWasm64": False,
        "notes": "Fast closure-based nanoda fork; hard-depends on mimalloc, memmap2, and libc.",
    },
    "mathgraph": {
        "tier": "patchable",
        "wasmTarget": "Rust (blocked by mimalloc, memmap2)",
        "supportsWasm64": False,
        "notes": "Based on sokonanoda; hard-depends on mimalloc and memmap2.",
    },
    "nanobruijn": {
        "tier": "patchable",
        "wasmTarget": "Rust (blocked by stacker/psm)",
        "supportsWasm64": False,
        "notes": "Depends on the stacker crate (native asm dynamic stack growth via psm), which does not support wasm32/wasm64.",
    },
    "nanoclo": {
        "tier": "patchable",
        "wasmTarget": "Rust (blocked by stacker/psm + mimalloc)",
        "supportsWasm64": False,
        "notes": "Delayed-substitution nanoda fork; depends on stacker (native asm) and mimalloc.",
    },
    "con-ron-stream": {
        "tier": "patchable",
        "wasmTarget": "Rust (disk-backed temp cache)",
        "supportsWasm64": False,
        "notes": "Experimental disk-backed driver for con-ron; requires filesystem cache directory (OPFS in browser).",
    },
    "official": {
        "tier": "heavy",
        "wasmTarget": "C++ via Emscripten (Qedium/lean4-wasm)",
        "supportsWasm64": True,
        "notes": "Official Lean 4 C++ kernel can compile to wasm32/wasm64 via Emscripten (USE_GMP=OFF), but requires a multi-tens-of-MB Lean runtime bundle.",
    },
    "official-nightly": {
        "tier": "heavy",
        "wasmTarget": "C++ via Emscripten",
        "supportsWasm64": True,
        "notes": "Nightly Lean 4 C++ kernel; same heavy Emscripten build requirements as official.",
    },
    "lazylean": {
        "tier": "heavy",
        "wasmTarget": "C++ via Emscripten (needs Wasm-GMP, no fork())",
        "supportsWasm64": True,
        "notes": "C++ Krivine machine with explicit stack (great for browser!), but depends on GMP and POSIX fork() for -j workers.",
    },
    "tenet-hs": {
        "tier": "heavy",
        "wasmTarget": "Haskell via GHC wasm32-wasi (LLVM)",
        "supportsWasm64": False,
        "notes": "Zero Hackage deps beyond GHC boot libs! Compiles with GHC's official wasm32-wasi LLVM backend, producing a ~15 MB Wasm binary (wasm32 only today).",
    },
    "eink0rn": {
        "tier": "heavy",
        "wasmTarget": "Haskell via GHC wasm32-wasi",
        "supportsWasm64": False,
        "notes": "Haskell kernel tuned for -j8 and up to 13 GB RTS heap; GHC Wasm backend is currently wasm32-only.",
    },
    "tenet": {
        "tier": "heavy",
        "wasmTarget": "C# via .NET browser-wasm / NativeAOT-LLVM",
        "supportsWasm64": False,
        "notes": ".NET 10 supports browser-wasm (Mono/NativeAOT-LLVM), but ships a 15–30 MB runtime.",
    },
    "tenet-jvm": {
        "tier": "heavy",
        "wasmTarget": "Java via TeaVM / GraalVM WasmGC",
        "supportsWasm64": False,
        "notes": "Requires non-LLVM JVM-to-WasmGC toolchain; tuned for large-stack JVM thread + 10+ GB heap.",
    },
    "lean4lean": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 -> C -> Emscripten",
        "supportsWasm64": True,
        "notes": "Lean compiles to C, so Emscripten cross-compilation requires building libleanshared per pinned lean-toolchain.",
    },
    "con-leche": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 -> C -> Emscripten (covered by con-ron)",
        "supportsWasm64": True,
        "notes": "Verified Lean checker; its Aeneas-verified Rust port (con-ron) already runs natively in wasm64 here.",
    },
    "ind-models": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 -> C -> Emscripten",
        "supportsWasm64": True,
        "notes": "Built on the official Lean 4 runtime; requires full Emscripten Lean toolchain.",
    },
    "mini": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 -> C -> Emscripten",
        "supportsWasm64": True,
        "notes": "Small educational Lean-in-Lean kernel; still requires full Lean C runtime in Emscripten.",
    },
    "metalean-fast": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 + Rust filter",
        "supportsWasm64": False,
        "notes": "Requires Lean runtime plus external Rust filter subprocess.",
    },
    "metalean-slow": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 + Rust filter",
        "supportsWasm64": False,
        "notes": "Unoptimized verified Lean checker requiring full Lean runtime.",
    },
    "canonical-min": {
        "tier": "heavy",
        "wasmTarget": "Lean 4 -> C -> Emscripten",
        "supportsWasm64": False,
        "notes": "Lean 4 inhabitation solver; requires full Lean runtime.",
    },
    "lean4cobol": {
        "tier": "heavy",
        "wasmTarget": "GnuCOBOL -> C -> Emscripten (libcob + GMP)",
        "supportsWasm64": False,
        "notes": "GnuCOBOL emits C, so Emscripten is possible in principle if libcob + GMP are cross-compiled.",
    },
    "rpylean": {
        "tier": "heavy",
        "wasmTarget": "RPython -> C -> Emscripten",
        "supportsWasm64": False,
        "notes": "RPython translates to C, but PyPy/RPython Emscripten builds are unmaintained and fragile.",
    },
    "sedno": {
        "tier": "heavy",
        "wasmTarget": "sed scripts on Rust sedes + shell",
        "supportsWasm64": False,
        "notes": "Orchestrates multiple sedes (Rust sed) processes via POSIX shell and sort.",
    },
    "alien": {
        "tier": "non-wasm",
        "wasmTarget": "None (SBCL native compiler)",
        "supportsWasm64": False,
        "notes": "Fastest Arena checker, compiled by SBCL (custom native compiler, no LLVM or Wasm backend).",
    },
    "lean-jl": {
        "tier": "non-wasm",
        "wasmTarget": "None (Julia LLVM has no production browser runtime)",
        "supportsWasm64": False,
        "notes": "Uses LLVM for native JIT, but Julia's runtime/GC/stdlib do not compile cleanly to browser Wasm.",
    },
    "nanoclo-fortran": {
        "tier": "non-wasm",
        "wasmTarget": "None (Flang Wasm runtime + OpenMP immature)",
        "supportsWasm64": False,
        "notes": "Uses Fortran 2018 + OpenMP (OMP_STACKSIZE=1G); LLVM Flang lacks a production Wasm runtime.",
    },
    "con-agua": {
        "tier": "non-wasm",
        "wasmTarget": "None (hand-emitted x86-64 assembly)",
        "supportsWasm64": False,
        "notes": "Compiled directly to x86-64 assembly; inherently architecture-specific.",
    },
    "con-panqueque": {
        "tier": "non-wasm",
        "wasmTarget": "None (CakeML Pancake native backend)",
        "supportsWasm64": False,
        "notes": "Verified CakeML Pancake low-level code targeting native ISAs (x86/ARM/RISC-V), not Wasm.",
    },
    "vow-lean-kernel": {
        "tier": "non-wasm",
        "wasmTarget": "None (Vow/Cranelift native backend)",
        "supportsWasm64": False,
        "notes": "Self-hosted Vow compiler uses Cranelift without a Wasm target.",
    },
    "overfull": {
        "tier": "non-wasm",
        "wasmTarget": "None (plain TeX)",
        "supportsWasm64": False,
        "notes": "Plain TeX macro kernel; would require embedding a full Wasm TeX engine.",
    },
}


def ensure_downloads():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    results_path = DATA_DIR / "results.json"
    tests_tar = DATA_DIR / "lean-arena-tests.tar.gz"
    if not results_path.exists():
        print(f"Downloading {RESULTS_URL}...")
        urllib.request.urlretrieve(RESULTS_URL, results_path)
    if not tests_tar.exists():
        print(f"Downloading {TESTS_URL}...")
        urllib.request.urlretrieve(TESTS_URL, tests_tar)
    return results_path, tests_tar


def extract_tests(tests_tar: Path) -> dict[str, str]:
    TESTS_OUT.mkdir(parents=True, exist_ok=True)
    mapping: dict[str, str] = {}
    with tarfile.open(tests_tar, "r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile() or not member.name.endswith(".ndjson"):
                continue
            # member.name looks like "good/bugs/nat-log2-not-native.ndjson" or "bad/..."
            parts = member.name.split("/", 1)
            if len(parts) != 2:
                continue
            rel_name = parts[1][:-len(".ndjson")]
            out_path = TESTS_OUT / f"{rel_name}.ndjson"
            out_path.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is not None:
                out_path.write_bytes(src.read())
                mapping[rel_name] = f"tests/{rel_name}.ndjson"
    return mapping


def build_catalog(results_path: Path, test_paths: dict[str, str]):
    raw = json.loads(results_path.read_text(encoding="utf-8"))
    results_by_checker: dict[str, list[dict]] = {}
    baseline_by_test: dict[str, dict[str, dict]] = {}

    baseline_checkers = {"official", "sieve", "kefir", "kefir-wasm", "con-ron", "nanoda", "kiota", "gruszka", "pestka-wasm", "evmlean"}

    for row in raw["results"]:
        cname = row["checker"]
        tname = row["test"]
        results_by_checker.setdefault(cname, []).append(row)
        if cname in baseline_checkers:
            baseline_by_test.setdefault(tname, {})[cname] = {
                "status": row.get("status"),
                "correctness": row.get("correctness"),
                "wall_time": row.get("wall_time"),
                "max_rss": row.get("max_rss"),
            }

    checkers_out = []
    for c in raw["checkers"]:
        name = c["name"]
        rows = results_by_checker.get(name, [])
        reject_ok = sum(1 for r in rows if r.get("status") == "rejected" and r.get("correctness") == "correct")
        reject_bad = sum(1 for r in rows if r.get("status") == "accepted" and r.get("correctness") == "wrong")
        accept_ok = sum(1 for r in rows if r.get("status") == "accepted" and r.get("correctness") == "correct")
        accept_bad = sum(1 for r in rows if r.get("status") == "rejected" and r.get("correctness") == "wrong")
        declined = sum(1 for r in rows if r.get("status") in ("declined", "timeout", "error", "crash"))

        mathlib_row = next((r for r in rows if r["test"] == "mathlib"), None)
        prelude_row = next((r for r in rows if r["test"] == "init-prelude"), None)

        wmeta = WASM_STATUS.get(name, {
            "tier": "non-wasm",
            "wasmTarget": "Unclassified",
            "supportsWasm64": False,
            "notes": "",
        })

        checkers_out.append({
            "name": name,
            "language": c.get("language", "unknown"),
            "version": c.get("version") or (c.get("rev", "")[:7]),
            "url": c.get("url", ""),
            "rev": c.get("rev", ""),
            "commitDate": c.get("commit_date", ""),
            "threads": c.get("threads", 1),
            "description": (c.get("description") or "").strip(),
            "stats": {
                "rejectOk": reject_ok,
                "rejectWrong": reject_bad,
                "acceptOk": accept_ok,
                "acceptWrong": accept_bad,
                "declined": declined,
                "mathlibWallSec": mathlib_row.get("wall_time") if mathlib_row and mathlib_row.get("status") == "accepted" else None,
                "mathlibRssBytes": mathlib_row.get("max_rss") if mathlib_row and mathlib_row.get("status") == "accepted" else None,
                "preludeWallSec": prelude_row.get("wall_time") if prelude_row and prelude_row.get("status") == "accepted" else None,
            },
            "wasm": wmeta,
        })

    tests_out = []
    for t in raw["tests"]:
        name = t["name"]
        group = name.split("/")[0] if "/" in name else "corpus"
        rel_url = test_paths.get(name)
        size = t.get("size", 0)
        if rel_url:
            runnable_reason = "Bundled from lean-arena-tests.tar.gz"
        elif size > 10_000_000:
            runnable_reason = f"Excluded from tarball ({t.get('size_str', '')} > 10 MB); upload locally to test under wasm64"
        else:
            runnable_reason = "Corner case (outcome: either) not included in good/bad tarball"

        tests_out.append({
            "name": name,
            "group": group,
            "outcome": t.get("outcome", "either"),
            "size": size,
            "sizeStr": t.get("size_str", ""),
            "lines": t.get("lines", 0),
            "leanVersion": t.get("lean_version", ""),
            "exportVersion": t.get("lean4export_version", ""),
            "description": (t.get("description") or "").strip(),
            "runnable": rel_url is not None,
            "url": rel_url,
            "runnableReason": runnable_reason,
            "baseline": baseline_by_test.get(name, {}),
        })

    catalog = {
        "meta": {
            "source": "https://arena.lean-lang.org/results.json",
            "arenaMeta": raw.get("meta", {}),
            "totalCheckers": len(checkers_out),
            "totalTests": len(tests_out),
            "runnableTests": sum(1 for t in tests_out if t["runnable"]),
        },
        "checkers": checkers_out,
        "tests": tests_out,
    }

    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    out_file = PUBLIC_DIR / "arena-catalog.json"
    out_file.write_text(json.dumps(catalog), encoding="utf-8")
    print(f"Wrote {out_file} ({out_file.stat().st_size / 1024:.1f} KB)")
    print(f"Extracted {len(test_paths)} runnable tests to {TESTS_OUT}")


if __name__ == "__main__":
    results_path, tests_tar = ensure_downloads()
    test_paths = extract_tests(tests_tar)
    build_catalog(results_path, test_paths)
