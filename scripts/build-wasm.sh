#!/usr/bin/env bash
# Builds all Tier-1 Lean Kernel Arena Rust checkers to both:
#   - wasm64-unknown-unknown (WebAssembly 3.0 Memory64 + Table64, via nightly -Z build-std)
#   - wasm32-unknown-unknown (32-bit fallback for Safari & pre-3.0 browsers)
#
# Key empirical flags:
#   -C target-feature=+simd128          Enable Wasm 128-bit SIMD
#   -C link-arg=-zstack-size=33554432   Raise Rust linear shadow stack from 1 MiB -> 32 MiB
#                                       (prevents stack underflow past address 0 in con-ron/kefir)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/web/public/wasm"
mkdir -p "$OUT"

FLAGS="-C target-feature=+simd128 -C link-arg=-zstack-size=33554432"

declare -A ARTIFACTS=(
  ["sieve-wasm"]="sieve_wasm.wasm:sieve"
  ["kefir-wasm"]="kefir_wasm_bridge.wasm:kefir"
  ["con-ron-wasm"]="con_ron_wasm.wasm:con-ron"
  ["nanoda-wasm"]="nanoda_wasm.wasm:nanoda"
)

for wrapper in sieve-wasm kefir-wasm con-ron-wasm nanoda-wasm; do
  IFS=':' read -r artifact name <<< "${ARTIFACTS[$wrapper]}"
  manifest="$ROOT/wasm-wrappers/$wrapper/Cargo.toml"

  echo "=== Building $name (wasm64-unknown-unknown) ==="
  RUSTFLAGS="$FLAGS" cargo +nightly build --release \
    --manifest-path "$manifest" \
    --target wasm64-unknown-unknown \
    -Z build-std=std,panic_abort
  cp "$ROOT/wasm-wrappers/$wrapper/target/wasm64-unknown-unknown/release/$artifact" "$OUT/$name.wasm64.wasm"

  echo "=== Building $name (wasm32-unknown-unknown) ==="
  RUSTFLAGS="$FLAGS" cargo build --release \
    --manifest-path "$manifest" \
    --target wasm32-unknown-unknown
  cp "$ROOT/wasm-wrappers/$wrapper/target/wasm32-unknown-unknown/release/$artifact" "$OUT/$name.wasm32.wasm"
done

ls -lh "$OUT"
