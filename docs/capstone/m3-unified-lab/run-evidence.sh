#!/usr/bin/env bash
# Milestone 3 evidence at the current commit of the capstone clone.
# Usage: run_m3_evidence.sh <repo> <outdir>
set -u
REPO="$1"; OUT="$2"
mkdir -p "$OUT/baseline"
export NO_COLOR=1 FORCE_COLOR=0
cd "$REPO" || exit 1

stamp() { date -u +%FT%TZ; }
header() {
  echo "commit:   $(git rev-parse HEAD)"
  echo "dirty:    $([ -z "$(git status --porcelain)" ] && echo no || echo yes)"
  echo "started:  $(stamp)"
  echo "node:     $(node --version)   pnpm: $(pnpm --version)"
  echo "command:  $1"
  echo "----------------------------------------------------------------"
}
run() { # run <logfile> <label> <cmd...>
  local log="$OUT/$1"; shift; local label="$1"; shift
  { header "$label"; "$@" 2>&1; echo "----------------------------------------------------------------"; echo "exit code: $?   finished: $(stamp)"; } > "$log"
  tail -1 "$log"
}

echo "[1] host bridge tests"
run 01-host-bridge-tests.txt "vitest run test/host-bridge.test.ts --reporter=verbose" pnpm --filter @yggdrasil/engine exec vitest run test/host-bridge.test.ts --reporter=verbose
echo "[2] baseline (fingerprints must equal Milestone 2)"
YGG_BASELINE_OUT="$(cygpath -w "$OUT/baseline")" run 02-baseline-run.txt "pnpm --filter @yggdrasil/engine baseline" pnpm --filter @yggdrasil/engine baseline
echo "[3] suites"
{
  header "typecheck + full test suites (engine, db, mcp-server, lab)"
  for step in "@yggdrasil/engine typecheck" "@yggdrasil/engine test" "@yggdrasil/db test" "@yggdrasil/mcp-server test" "@yggdrasil/lab typecheck" "@yggdrasil/lab test"; do
    set -- $step
    echo; echo "### pnpm --filter $1 $2"
    pnpm --filter "$1" "$2" 2>&1 | tail -14
    echo "### exit code: ${PIPESTATUS[0]}"
  done
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/03-full-test-suites.txt" 2>&1
grep -E "^### |Test Files|Tests " "$OUT/03-full-test-suites.txt"
echo "[4] installer"
{ header "pnpm --filter @yggdrasil/lab build:win"; pnpm --filter @yggdrasil/lab build:win 2>&1 | tail -12; echo "exit code: ${PIPESTATUS[0]}  finished: $(stamp)"; ls -la packages/lab/dist/*.exe; sha256sum packages/lab/dist/YggdrasilLab-Setup-0.3.9.exe; } > "$OUT/04-installer-build.txt" 2>&1
tail -3 "$OUT/04-installer-build.txt"
echo "ALL DONE $(stamp)"
