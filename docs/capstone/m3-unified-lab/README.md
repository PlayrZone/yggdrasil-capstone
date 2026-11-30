# Milestone 3 — unified research laboratory, first slice

**Build under evaluation:** Yggdrasil Lab **v0.3.9**, tag `milestone-3-unified-lab`.
**Evidence taken at commit:** `91f6cf8` (clean working tree), 30 November 2026, Windows 11, Node 24.13.1.
**No language model was called for anything on this page.**

## Scope change, documented

On 30 November 2026 the project's architecture changed: the Gahalla voxel engine becomes the permanent physical world and research laboratory, and Yggdrasil stays the mind. The directive is recorded in full at [`docs/unified-lab/DIRECTIVE-2026-11-30.md`](../../unified-lab/DIRECTIVE-2026-11-30.md).

| | Owns |
|---|---|
| Gahalla | bodies in space, terrain, materials, physics, building, resources, weather, ecosystems, rendering, simulation time |
| Yggdrasil | cognition, memory, learning, personality, motivation, social reasoning, knowledge, skills; stays headless |

The reason is practical. The research needs human participants who can enter the world and talk to its inhabitants, and maintaining one world for research and a second for people would double the work.

This milestone is deliberately small: **two beings, one thin connection, measured.** The larger plan the directive asks for (audit of both codebases, dependency map, migration strategy, acceptance tests) is not done yet and is listed under "Still owed".

## What was built

| Piece | Where | What it does |
|---|---|---|
| Host bridge | [`packages/engine/src/host/`](../../../packages/engine/src/host/) | `PhysicalHost`: the least a physical world must supply today (ground height). `HostedRun`: places a run in a host's world; the host calls `step`, so the host owns the clock. |
| Bridge tests | [`packages/engine/test/host-bridge.test.ts`](../../../packages/engine/test/host-bridge.test.ts) | 10 tests, with 2 and with 24 beings. |
| Gahalla terrain host | Gahalla repo, `packages/boot/src/lab/GahallaTerrainHost.ts` | Gahalla's seeded voxel world answering `surfaceHeight`. |
| Headless test in Gahalla | Gahalla repo, `packages/boot/src/lab/labBridge.test.ts` | Two beings on the voxel world for 1,200 ticks, each followed by id. |
| Visible page in Gahalla | Gahalla repo, `playground/lab.html` and `playground/src/lab.ts` | The same two beings drawn on the voxel terrain. |

The Gahalla engine is a separate, private repository (bridge code at its local commit `b052115`). Its side of the bridge is about 300 lines including the test and the page; this repository holds the Yggdrasil side, the test output from the Gahalla side (section 4) and the screenshot.

## Evidence

### 1. The bridge only reads; it does not change a run

Source: [`01-host-bridge-tests.txt`](01-host-bridge-tests.txt) — 10 of 10

- Every being's height equals the host's ground at its position.
- A run stepped through the bridge in three uneven calls has the same state fingerprint as a twin run advanced directly.
- The origin and scale mapping from the run's plane to host metres is applied exactly.

### 2. The engine behaves exactly as it did at Milestone 2

Source: [`baseline-summary.txt`](baseline-summary.txt), [`02-baseline-run.txt`](02-baseline-run.txt) — 20 of 20 checks

| Run | Fingerprint at Milestone 2 (20 Nov) | Fingerprint today |
|---|---|---|
| classic-100 | `922a417770768a31:1954073` | `922a417770768a31:1954073` |
| continent-60 | `156665ab88e25915:2820819` | `156665ab88e25915:2820819` |
| classic-300 | `f4d7e97a06b6bae2:3357792` | `f4d7e97a06b6bae2:3357792` |
| classic-1000 | `8b8c3a71d8ead821:1980353` | `8b8c3a71d8ead821:1980353` |

Adding the bridge moved nothing in the existing simulation.

### 3. Suites

Source: [`03-full-test-suites.txt`](03-full-test-suites.txt)

| Package | Type-check | Tests |
|---|---|---|
| engine | clean | 941 passed (65 files; 931 at Milestone 2, plus the 10 bridge tests) |
| db | - | 24 passed |
| mcp-server | - | 37 passed |
| lab | clean | 511 passed (11 files) |

### 4. Two beings on a Gahalla voxel world

Source: [`05-gahalla-two-beings-on-voxel-terrain.txt`](05-gahalla-two-beings-on-voxel-terrain.txt)

World: Gahalla seeded voxel terrain `my-first-world`, 192 m by 192 m, sea level 7.5 m. Run: seed `unified-lab-first-slice`, two founders, 1,200 ticks, sampled every 50 ticks.

| Being | Start (x, y, height) | End (x, y, height) | Path walked | Net distance | Height range | Alive at end |
|---|---|---|---|---|---|---|
| #1828 | 38.9, 136.0, 18.00 m | 45.1, 136.1, 18.00 m | 33.4 m | 6.2 m | 18.00 to 18.38 m | yes |
| #1829 | 99.1, 123.0, 20.25 m | 106.0, 126.7, 21.00 m | 31.5 m | 7.8 m | 19.50 to 21.00 m | yes |

- At every sample, each being's height equals the voxel surface under it.
- A second run from the same two seeds reproduces every sample exactly.
- At the 25 sampled ticks each being was moving, idle or without a plan, and neither was asleep. Neither died. What they did between samples was not recorded in this test.

![Two Yggdrasil beings standing on Gahalla voxel terrain](../../unified-lab/first-slice.png)

### 5. Installer

Source: [`04-installer-build.txt`](04-installer-build.txt)

`YggdrasilLab-Setup-0.3.9.exe` built from commit `91f6cf8`, 83,822,058 bytes, SHA-256 `fdf99271f991c008b8a5b4b583d1af49299327cd1ef91d51ddf5a801d4eaa46b`. Unsigned; Windows SmartScreen asks for confirmation. The acceptance harness was not re-run for this build: the desktop application's code is unchanged since v0.3.8, whose result (8 of 12 checks) is in the Milestone 2 evidence.

## Research record for this iteration

**Question for this step.** Can the existing mind run, unchanged and repeatably, inside a world it does not own?

**Why two beings.** The research programme starts with individuals, not populations. Two is the smallest number that still allows one being to meet another, and each can be followed by id through a whole run. Results are reported per being, never as an average.

**What was observed.** The table in section 4, and one incidental fact: both beings are unnamed. A being's name is empty until a reasoning mind names itself, and these two ran on the built-in policy with no model.

**What cannot be concluded.** Nothing about learning, discovery or communication. The beings behaved exactly as they would on Yggdrasil's own flat test world, because in this slice the ground is read but not acted on.

**Research materials not yet produced.** The planned study with 30 human participants has no protocol, consent material or measurement instrument in this repository yet, and no participant has been recruited. Any such study needs institutional review before recruitment.

## What this slice is not

- **The ground does not feed back.** Yggdrasil's own test world still simulates movement, needs and resources on a flat plane. Gahalla supplies height, the clock and the picture. A being can therefore walk through water or up a cliff. Nothing hides this.
- **The scale is squeezed.** The run's 2,000-unit plane is mapped onto 192 m of terrain, so one run unit is about 0.096 m here.
- **Gahalla's materials, physics, building and pathfinding are not used by the beings yet.**
- **No conversation with a human, no individual inspector, no observer, research or participant modes.**
- **The desktop lab application is functionally the same as v0.3.8.** The new code is in the engine and on the Gahalla side.

## Known problems carried forward

- Throughput at 1,000 beings is about half its September value (see the Milestone 2 evidence).
- Continuous integration is red on GitHub because of one Linux-only database test.
- The connection between the two repositories is a path to a neighbouring folder. It is opt-in, so Gahalla builds unchanged without it, but it is not a packaged dependency yet.

## Still owed from the directive

Audit of both codebases, a dependency map, a migration strategy, integration milestones and acceptance tests, all before any major rewrite. Two audits were started on 30 November and stopped unfinished when the work was narrowed to a single lane.

## Reproduce

```
pnpm install --frozen-lockfile
pnpm --filter @yggdrasil/engine exec vitest run test/host-bridge.test.ts
pnpm --filter @yggdrasil/engine baseline
```

The Gahalla-side test and page need the Gahalla repository with this one checked out beside it.

## Next

Let the ground matter: movement decided on Gahalla's terrain, with water and slope respected, for the same two beings. Then the first thing a being can sense and act on that Gahalla owns.
