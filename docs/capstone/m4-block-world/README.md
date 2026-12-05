# Milestone 4 — the laboratory world inside the lab: block bodies, a block world, recorded edits

**Build under evaluation:** Yggdrasil Lab **v0.3.10**, tag `milestone-4-block-world`.
**Evidence taken at commit:** `e6173c7` (clean working tree), 5 December 2026, Windows 11, Node 24.13.1.
**Gahalla engine used:** private repository, local commit `9951f86` (its code tree clean).
**No language model was called for anything on this page.** Every run used the built-in policy (`mind: reflex`).

## Scope, and what changed since Milestone 3

On 5 December the project direction was revised again and recorded word for word at [`docs/unified-lab/DIRECTIVE-2026-12-05.md`](../../unified-lab/DIRECTIVE-2026-12-05.md): the Gahalla engine is to become a block-building survival sandbox that serves as the permanent research laboratory, with humans and artificial-life individuals acting on the same world through the same physical means. It is original work with its own assets; it is not a copy of any existing game.

Milestone 3 showed two beings on a Gahalla terrain in a browser test page. This milestone moves that into the lab application and makes the world something that can be changed and measured:

1. The lab has a **Voxel World** tab that draws the lab's own run on Gahalla's terrain.
2. Each being has a **block body** from Gahalla's character system.
3. The terrain is drawn as **blocks**, and a person can **remove and place** blocks.
4. **Every edit is recorded**, and the record replays to the same world.

Still two beings, followed individually by id.

## What was built

| Piece | Where | What it does |
|---|---|---|
| Voxel World tab | [`packages/lab/src/renderer/voxel/`](../../../packages/lab/src/renderer/voxel/) | Draws the current run from the same frames as the World tab. No second simulation; Run, Pause and Speed are the lab's existing controls. Shows the edit record and a Reset world button. |
| The seam | [`seam.ts`](../../../packages/lab/src/renderer/voxel/seam.ts), [`gahallaAbsent.ts`](../../../packages/lab/src/renderer/voxel/gahallaAbsent.ts), [`electron.vite.config.ts`](../../../packages/lab/electron.vite.config.ts) | One aliased module links the lab to Gahalla. It is opt-in: without a Gahalla checkout beside this repository the lab type-checks, tests and builds as before and the tab says the checkout was not found. |
| Two beings in the lab | [`App.tsx`](../../../packages/lab/src/renderer/App.tsx) | The Population control now goes down to 2 (it stopped at 20). |
| Block bodies | Gahalla repo, `packages/boot/src/lab/LabVoxelView.ts` | One Gahalla block character per living being, look generated from the being's id, facing its direction of travel, walking or idle according to the run's own activity value. Clicking a label follows that being. |
| Block world | Gahalla repo, `packages/boot/src/lab/LabBlockWorld.ts` | One seeded terrain, Gahalla's existing edit session, an ordered record of every edit, replay and reset. |
| Engine change | Gahalla repo, `engine/src/render3d/VoxelWorld.ts`, `VoxelTerrainRuntime.ts` | Box edits now work on block terrain (they were skipped with a warning), and a new query returns the top face of the highest block in a column. |

The Gahalla engine is a separate, private repository. This repository holds the lab side, the Gahalla-side test output (section 3) and screenshots. The installer contains Gahalla's code in compiled form.

## Evidence

### 1. The existing engine did not move

Source: [`baseline-summary.txt`](baseline-summary.txt), [`01-baseline-run.txt`](01-baseline-run.txt) — 20 of 20 checks

| Run | Fingerprint at Milestone 2 (20 Nov) and Milestone 3 (30 Nov) | Fingerprint today |
|---|---|---|
| classic-100 | `922a417770768a31:1954073` | `922a417770768a31:1954073` |
| continent-60 | `156665ab88e25915:2820819` | `156665ab88e25915:2820819` |
| classic-300 | `f4d7e97a06b6bae2:3357792` | `f4d7e97a06b6bae2:3357792` |
| classic-1000 | `8b8c3a71d8ead821:1980353` | `8b8c3a71d8ead821:1980353` |

No file in `packages/engine` changed in this milestone.

### 2. Suites, and the build without Gahalla

Source: [`02-full-test-suites.txt`](02-full-test-suites.txt), [`03-lab-build-without-gahalla.txt`](03-lab-build-without-gahalla.txt)

| Package | Type-check | Tests |
|---|---|---|
| engine | clean | 941 passed (65 files) |
| db | - | 24 passed |
| mcp-server | - | 37 passed |
| lab | clean | 511 passed (11 files) |

The lab's 511 tests do not yet include a test of the new tab's code; it was checked by the Gahalla-side tests below and by driving the built application.

With the Gahalla checkout made absent, the lab type-checks and builds, and its page bundle is 1,948 kB. With Gahalla present it is 3,628 kB.

### 3. The block world, tested without graphics

Source: [`04-gahalla-block-world-tests.txt`](04-gahalla-block-world-tests.txt) — 6 of 6 lab-bridge tests, 27 of 27 engine tests in the two files touched

- **Standing on blocks.** A block is 0.75 m on each side (the engine's voxel size; the world was not rescaled). Every being's height is a whole number of blocks and equals the top face of the highest block under it. The engine's older surface query does not do this on block terrain: it differs from the block top by up to 1.5 m on this world, which is why the new query was needed.
- **One block at a time.** Removing the block under each of the two beings lowers that being's ground by exactly one block. Placing it back restores it, and placing one more raises it by exactly one block. Removing a block that is already gone, or placing into a filled cell, does nothing and records nothing.
- **Replay.** A record of more than 30 edits, replayed onto a fresh world built from the same seed, gives the same ground at every point of a grid over the whole terrain.
- **Reset.** Reset clears the record and returns the unedited ground.
- **Bodies.** The same id always gives the same body, and different ids give different bodies.

### 4. The packaged application

Source: [`packaged-check-log.txt`](packaged-check-log.txt), [`05-installer-build.txt`](05-installer-build.txt)

`YggdrasilLab-Setup-0.3.10.exe` built from commit `e6173c7` with Gahalla commit `9951f86` beside it, 84,168,040 bytes, SHA-256 `9fc9397c8549ed00ca44c85a03633d4c0ddf7a550a6be64e2240c9e4f6f42232`. Unsigned; Windows SmartScreen asks for confirmation.

The packaged application (not the development build) was started with an empty profile, reported `mind: reflex`, ran two beings, and recorded one removal and one placement at block (150, 186, 25), both at run tick 88.

![Two beings on the block world, packaged v0.3.10](packaged-1-block-world-two-beings.png)

![After removing one block and placing one in the same cell: the placed block is stone, the edit record shows both](packaged-4-after-place.png)

Two screenshots taken during review in the development tree (version label v0.3.6 there) show a being's ground changing:

![The block under being #1828 removed: it stands one block lower](review-block-removed-under-being.png)

![Two blocks placed in that column: it stands on the placed block](review-being-on-placed-block.png)

### 5. Acceptance harness for the rest of the lab

Source: [`06-accept-log.txt`](06-accept-log.txt), [`accept-report.json`](accept-report.json)

The desktop application changed in this milestone, so the harness that drives the built application was run again: **10 of 12 checks pass**. `offers` and `perf` fail, the same two that failed in October. (The November run recorded 8 of 12 on a busy machine.) The harness does not yet cover the Voxel World tab; section 4 is the check for that.

## Research record for this iteration

**Question for this step.** Can the world a being stands in be changed by a person through the world's own mechanics, with each change recorded well enough to rebuild the same world?

**What was observed.** Yes, for single blocks removed and placed by a person. Per being: removing the top block under #1828 and under #1829 lowered each one's ground by 0.75 m, and the same record replayed gives the same ground.

**What cannot be concluded.** Nothing about learning, perception or behaviour. The beings do not know the world has blocks. A being whose ground is removed is drawn lower, but its mind is not told and does not react.

**How this falls short of the directive, stated plainly.**

- *Equal embodiment is not met.* Only a person can edit. A removed block vanishes and a placed block comes from nowhere, because there is no inventory. Under the directive nothing may be fabricated this way, for people or for beings.
- *The person is not in the world.* Edits are made with the pointer from a camera, not by a body standing in the world.
- *The record is thin.* It lives in memory, is lost when the lab closes, and stores the run's tick but not which run.
- *The ground does not feed back.* Movement, needs and resources are still simulated on the run's own flat plane, squeezed onto the terrain at 0.096 m per unit, so a walking body walks nearly in place.

**Research materials not yet produced.** The planned study with 30 human participants still has no protocol, consent material or measurement instrument in this repository, and no participant has been recruited. It needs institutional review before recruitment.

## Known problems carried forward

- Throughput at 1,000 beings is still about half its September value (169 steps per second in today's baseline run).
- Continuous integration is red on GitHub because of one Linux-only database test.
- The link between the two repositories is a path to a neighbouring folder. The Gahalla file is not type-checked against the lab's interface from this repository, so a mismatch would show only at run time.
- With Gahalla present the lab carries a second copy of the three.js library and Gahalla engine code that never runs.
- The pointer highlight tests the terrain every frame; its cost was not measured.
- The audit of both codebases, the dependency map and the migration plan asked for on 30 November are still not done.

## Reproduce

```
pnpm install --frozen-lockfile
pnpm --filter @yggdrasil/engine baseline
pnpm --filter @yggdrasil/lab typecheck
pnpm --filter @yggdrasil/lab test
pnpm --filter @yggdrasil/lab build
```

Without the Gahalla repository the build succeeds and the Voxel World tab reports that the checkout was not found. The installer on the release page includes it.

## Next

A body for the person in the world, and the first action a being can take on a block, both through the same mechanics, with removed blocks going somewhere instead of vanishing.
