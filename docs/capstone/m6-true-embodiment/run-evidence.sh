#!/usr/bin/env bash
# Milestone 6 evidence at the current commit of the capstone clone.
# Usage: run_m6_evidence.sh <repo> <gahalla-repo> <outdir> <lab-version>
set -u
REPO="$1"; GAHALLA="$2"; OUT="$3"; VER="$4"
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

echo "[1] baseline (fingerprints must equal Milestones 2 to 5)"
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

echo "[3] Milestone 6 engine tests, by name"
{
  header "engine: vitest run <the Milestone 6 test files> --reporter=verbose"
  pnpm --filter @yggdrasil/engine exec vitest run test/embodiment.test.ts test/ground-layer.test.ts test/ground.test.ts test/ground-off.test.ts test/conversation.test.ts test/conversation-pin.test.ts test/movement.test.ts test/unknown-materials.test.ts test/unknown-materials-off.test.ts test/decisions.test.ts test/replay.test.ts --reporter=verbose 2>&1 | grep -v "^$" | tail -150
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/03-milestone-6-engine-tests.txt" 2>&1
grep -E "exit code|Test Files|Tests " "$OUT/03-milestone-6-engine-tests.txt"

echo "[3b] Milestone 6 lab tests, by name"
{
  header "lab: vitest run <the Milestone 6 test files> --reporter=verbose"
  pnpm --filter @yggdrasil/lab exec vitest run test/callGuard.test.ts test/simMinds.test.ts test/inspection.test.ts test/simSave.test.ts test/runFiles.test.ts --reporter=verbose 2>&1 | grep -v "^$" | tail -110
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/03b-milestone-6-lab-tests.txt" 2>&1
grep -E "exit code|Test Files|Tests " "$OUT/03b-milestone-6-lab-tests.txt"

echo "[4] lab builds without the Gahalla checkout (what the public CI sees)"
{
  header "GAHALLA_CHECKOUT=<a path that does not exist>: lab typecheck, then electron-vite build"
  echo "### typecheck"
  GAHALLA_CHECKOUT="C:/does-not-exist/GahallaGameEngine" pnpm --filter @yggdrasil/lab typecheck 2>&1 | tail -4
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "### build"
  GAHALLA_CHECKOUT="C:/does-not-exist/GahallaGameEngine" pnpm --filter @yggdrasil/lab build 2>&1 | tail -9
  echo "### exit code: ${PIPESTATUS[0]}"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/04-lab-build-without-gahalla.txt" 2>&1
grep -E "exit code|index-.*js" "$OUT/04-lab-build-without-gahalla.txt"

echo "[5] Gahalla side: the view of the run's world"
{
  echo "gahalla commit: $(git -C "$GAHALLA" rev-parse HEAD)   (private repository, local branch $(git -C "$GAHALLA" rev-parse --abbrev-ref HEAD))"
  echo "gahalla code dirty: $([ -z "$(git -C "$GAHALLA" status --porcelain -- engine packages playground)" ] && echo no || echo yes)   (engine/, packages/, playground/)"
  echo "started:  $(stamp)"
  echo "----------------------------------------------------------------"
  echo "### pnpm exec vitest run --config packages/boot/vitest.config.ts --reporter=verbose"
  (cd "$GAHALLA" && pnpm exec vitest run --config packages/boot/vitest.config.ts --reporter=verbose 2>&1)
  echo "### exit code: $?"
  echo "----------------------------------------------------------------"; echo "finished: $(stamp)"
} > "$OUT/05-gahalla-world-tests.txt" 2>&1
grep -E "exit code|Test Files|Tests " "$OUT/05-gahalla-world-tests.txt"

echo "[6] installer (Gahalla checkout present); output folder dist/m6"
{
  header "electron-vite build, then electron-builder --win -c.directories.output=dist/m6"
  echo "gahalla commit bundled: $(git -C "$GAHALLA" rev-parse HEAD)"
  pnpm --filter @yggdrasil/lab exec electron-vite build 2>&1 | tail -8
  echo "### build exit code: ${PIPESTATUS[0]}"
  pnpm --filter @yggdrasil/lab exec electron-builder --win -c.directories.output=dist/m6 2>&1 | tail -16
  echo "### package exit code: ${PIPESTATUS[0]}  finished: $(stamp)"
  ls -la packages/lab/dist/m6/*.exe
  sha256sum "packages/lab/dist/m6/YggdrasilLab-Setup-$VER.exe"
} > "$OUT/06-installer-build.txt" 2>&1
tail -5 "$OUT/06-installer-build.txt"

echo "[7] acceptance harness on the built app"
{ header "node e2e/accept.mjs --shots=<outdir>/accept"; (cd packages/lab && node e2e/accept.mjs "--shots=$(cygpath -w "$OUT/accept")" 2>&1 | tail -60); echo "----------------------------------------------------------------"; echo "exit code: ${PIPESTATUS[0]}   finished: $(stamp)"; } > "$OUT/07-accept-log.txt" 2>&1
tail -20 "$OUT/07-accept-log.txt"
echo "dirty after: $([ -z "$(git status --porcelain)" ] && echo no || echo yes)"
echo "ALL DONE $(stamp)"
