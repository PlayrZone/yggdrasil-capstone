#!/usr/bin/env bash
# Milestone 4 evidence at the current commit of the capstone clone.
# Usage: run_m4_evidence.sh <repo> <gahalla-repo> <outdir>
set -u
REPO="$1"; GAHALLA="$2"; OUT="$3"
mkdir -p "$OUT/baseline" "$OUT/accept"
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

echo "[1] baseline (fingerprints must equal Milestones 2 and 3)"
{ header "pnpm --filter @yggdrasil/engine baseline"; YGG_BASELINE_OUT="$(cygpath -w "$OUT/baseline")" pnpm --filter @yggdrasil/engine baseline 2>&1; echo "----------------------------------------------------------------"; echo "exit code: $?   finished: $(stamp)"; } > "$OUT/01-baseline-run.txt"
tail -1 "$OUT/01-baseline-run.txt"

echo "[2] suites"
{
  header "typecheck + full test suites (engine, db, mcp-server, lab)"
  for step in "@yggdrasil/engine typecheck" "@yggdrasil/engine test" "@yggdrasil/db test" "@yggdrasil/mcp-server test" "@yggdrasil/lab typecheck" "@yggdrasil/lab test"; do
    set -- $step
    echo; echo "### pnpm --filter $1 $2"
    pnpm --filter "$1" "$2" 2>&1 | tail -14
    echo "### exit code: ${PIPESTATUS[0]}"
  done
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/02-full-test-suites.txt" 2>&1
grep -E "^### |Test Files|Tests " "$OUT/02-full-test-suites.txt"

echo "[3] lab builds without the Gahalla checkout (what the public CI sees)"
{
  header "GAHALLA_CHECKOUT=<a path that does not exist>: lab typecheck, then electron-vite build"
  echo "### typecheck"
  GAHALLA_CHECKOUT="C:/does-not-exist/GahallaGameEngine" pnpm --filter @yggdrasil/lab typecheck 2>&1 | tail -4
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "### build"
  GAHALLA_CHECKOUT="C:/does-not-exist/GahallaGameEngine" pnpm --filter @yggdrasil/lab build 2>&1 | tail -9
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/03-lab-build-without-gahalla.txt" 2>&1
grep -E "exit code|index-.*js" "$OUT/03-lab-build-without-gahalla.txt"

echo "[4] Gahalla side: block world and bridge tests, engine voxel tests"
{
  echo "gahalla commit: $(git -C "$GAHALLA" rev-parse HEAD)   (private repository, local branch $(git -C "$GAHALLA" rev-parse --abbrev-ref HEAD))"
  echo "gahalla code dirty: $([ -z "$(git -C "$GAHALLA" status --porcelain -- engine packages playground)" ] && echo no || echo yes)   (engine/, packages/, playground/)"
  echo "yggdrasil engine read from: sibling checkout YggdrasilLab, commit $(git -C "$GAHALLA/../YggdrasilLab" rev-parse HEAD)"
  echo "started:  $(stamp)"
  echo "----------------------------------------------------------------"
  echo "### pnpm exec vitest run --config packages/boot/vitest.config.ts --reporter=verbose"
  (cd "$GAHALLA" && pnpm exec vitest run --config packages/boot/vitest.config.ts --reporter=verbose 2>&1)
  echo "### exit code: $?"
  echo
  echo "### engine: vitest run test/voxel-terrain-runtime.test.ts test/world-runtime.test.ts --reporter=verbose"
  (cd "$GAHALLA/engine" && pnpm exec vitest run test/voxel-terrain-runtime.test.ts test/world-runtime.test.ts --reporter=verbose 2>&1 | tail -45)
  echo "### exit code: $?"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/04-gahalla-block-world-tests.txt" 2>&1
grep -E "exit code|Test Files|Tests " "$OUT/04-gahalla-block-world-tests.txt"

echo "[5] installer (Gahalla checkout present)"
{ header "pnpm --filter @yggdrasil/lab build:win"; echo "gahalla commit bundled: $(git -C "$GAHALLA" rev-parse HEAD)"; pnpm --filter @yggdrasil/lab build:win 2>&1 | tail -16; echo "exit code: ${PIPESTATUS[0]}  finished: $(stamp)"; ls -la packages/lab/dist/*.exe; sha256sum packages/lab/dist/YggdrasilLab-Setup-0.3.10.exe; } > "$OUT/05-installer-build.txt" 2>&1
tail -4 "$OUT/05-installer-build.txt"

echo "[6] acceptance harness on the built app"
{ header "node e2e/accept.mjs --shots=<outdir>/accept"; (cd packages/lab && node e2e/accept.mjs "--shots=$(cygpath -w "$OUT/accept")" 2>&1 | tail -60); echo "----------------------------------------------------------------"; echo "exit code: ${PIPESTATUS[0]}   finished: $(stamp)"; } > "$OUT/06-accept-log.txt" 2>&1
tail -20 "$OUT/06-accept-log.txt"
echo "ALL DONE $(stamp)"
