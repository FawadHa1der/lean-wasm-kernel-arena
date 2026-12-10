#!/usr/bin/env python3
"""
Clones the Tier-1 upstream Lean Kernel Arena checker repositories into
third_party/ at the exact git revisions pinned in arena-catalog.json.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "web" / "public" / "arena-catalog.json"
THIRD_PARTY = ROOT / "third_party"

TIER1_CHECKERS = ["sieve", "kefir", "con-ron", "nanoda"]


def main():
    if not CATALOG.exists():
        print("arena-catalog.json not found; run python3 scripts/sync-arena-data.py first.", file=sys.stderr)
        sys.exit(1)

    data = json.loads(CATALOG.read_text(encoding="utf-8"))
    by_name = {c["name"]: c for c in data["checkers"]}
    THIRD_PARTY.mkdir(parents=True, exist_ok=True)

    for name in TIER1_CHECKERS:
        c = by_name.get(name)
        if not c or not c.get("url"):
            print(f"[SKIP] {name}: missing url in catalog")
            continue
        dst = THIRD_PARTY / name
        if dst.exists():
            print(f"[OK] {name} already exists at {dst}")
            continue
        print(f"Cloning {name} from {c['url']}...")
        subprocess.run(["git", "clone", "--depth=1", c["url"], str(dst)], check=True)
        rev = c.get("rev", "")
        if rev:
            head = subprocess.check_output(["git", "-C", str(dst), "rev-parse", "HEAD"], text=True).strip()
            if head != rev:
                subprocess.run(["git", "-C", str(dst), "fetch", "--depth=1", "origin", rev], check=False)
                subprocess.run(["git", "-C", str(dst), "checkout", rev], check=False)
        short = subprocess.check_output(["git", "-C", str(dst), "rev-parse", "--short", "HEAD"], text=True).strip()
        print(f"  -> {name} ready at {short}")


if __name__ == "__main__":
    main()
