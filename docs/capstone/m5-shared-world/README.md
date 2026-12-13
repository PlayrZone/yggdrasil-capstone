# Milestone 5 — a shared world: the run's own world in blocks, a body for the person, hearing, inventories

**Build under evaluation:** Yggdrasil Lab **v0.3.11**, tag `milestone-5-shared-world`.
**Evidence taken at commit:** `4a93cb1` (clean working tree), 12 December 2026, Windows 11, Node 24.13.1.
**Gahalla engine used:** private repository, local commit `82bc009` (its code tree clean).
**No language model was called for anything on this page.** Every run used the built-in policy (`mind: reflex`). No trained model exists yet.

## Scope, and what changed since Milestone 4

Milestone 4 left a block world that a person could edit, with three stated gaps: the terrain had nothing to do with the run's own world, a removed block vanished and a placed one came from nowhere, and nobody could talk to anybody in words. This milestone was asked for as: the beings talk to each other, the person talks to them and they to the person, world content (biomes, trees, animals), and an inventory, with the system ready for a mind that has language even though none has been trained.

The work began with a read-only audit of both codebases. It found that most of this already existed **inside the run** and had never been drawn or connected: eight regions, about 1,800 resource nodes of 20 kinds, seven kinds of animals, a real inventory on every being, and speech that is heard by proximity. So this milestone draws and connects what is real instead of adding decoration, in four steps:

1. **The block world is the run's own world.** Terrain, trees and animals come from the run.
2. **A ground view at true scale, and a body for the person.**
3. **Hearing.** What a being hears in words now reaches its mind; the person can speak into the world.
4. **Inventories.** What each being carries is shown; the person's blocks go somewhere.

Still two beings, followed individually by id.

## What was built

| Piece | Where | What it does |
|---|---|---|
| Hearing in the engine | [`packages/engine/src`](../../../packages/engine/src/) (`contract/types.ts`, `agent/AgentMind.ts`, `consciousness/prompt.ts`, `runner/Interventions.ts`), design note [`HEARING-2026-12-12.md`](../../unified-lab/HEARING-2026-12-12.md) | A mind's input gains `heard`: words this being heard someone else say (at most 6, not older than half a day), built from its own memories. A language-model mind sees them in its prompt, marked as something said that may be untrue. They never enter the knowledge store. `Experiment.sayAt` lets the person outside the run speak at a place; who hears is decided by the run's own perception radius (92 m by day, 38 m at night). |
| Communication in the lab | [`packages/lab/src/renderer/sim`](../../../packages/lab/src/renderer/sim/), [`voxel/VoxelWorldTab.tsx`](../../../packages/lab/src/renderer/voxel/VoxelWorldTab.tsx) | A Say box (usable while the person is in the world), words shown above the speaker, and a transcript: tick, speaker, speech act, words, who heard it and how far away each was. |
| Inventories in the lab | same | The run's own per-being inventories reach the tab as a change list. The person's blocks are shown in a row; right-click places the selected one. |
| The run's world in blocks | Gahalla repo, `packages/boot/src/lab/RunWorldTerrain.ts`, `LabWorldProps.ts` | Block terrain built from the run's regions and heights (coast sand, wetland clay, mountain stone, otherwise grass; water where the run says water). The run's resource nodes are drawn as block-built trees, bushes, boulders and small markers; its wildlife as box-built animals; its structures as block shelters; light follows the run's day and night. |
| Ground view and the person | Gahalla repo, `LabVoxelView.ts`, `LabBlockWorld.ts`, `LabPerson.ts` | A 192 m window at 1 run unit = 1 m that follows its subject and is rebuilt near an edge. Block edits are recorded in run-space block indices, so they survive a window move. "Enter the world" gives the person a body: WASD, 1.5 m/s (Shift 5 m/s), one block up per step, edits only within 4 m. |
| The person's inventory | Gahalla repo, `LabBlockWorld.ts` | Removing a block adds one unit of its material; placing takes one and is refused without one. The inventory always equals breaks minus places in the edit record, so a replayed record reproduces it. |

The Gahalla engine is a separate, private repository. This repository holds the Yggdrasil engine, the lab, the Gahalla-side test output (section 4) and screenshots. The installer contains Gahalla's code in compiled form. All assets are the project's own.

## Evidence

### 1. The existing engine's behaviour did not move

Source: [`baseline-summary.txt`](baseline-summary.txt), [`01-baseline-run.txt`](01-baseline-run.txt) — 20 of 20 checks

| Run | Fingerprint at Milestones 2, 3 and 4 | Fingerprint today |
|---|---|---|
| classic-100 | `922a417770768a31:1954073` | `922a417770768a31:1954073` |
| continent-60 | `156665ab88e25915:2820819` | `156665ab88e25915:2820819` |
| classic-300 | `f4d7e97a06b6bae2:3357792` | `f4d7e97a06b6bae2:3357792` |
| classic-1000 | `8b8c3a71d8ead821:1980353` | `8b8c3a71d8ead821:1980353` |

This milestone did change the engine (hearing). The fingerprints are of runs on the built-in policy, which ignores what it hears, so they show that adding the channel changed nothing those runs compute.

### 2. Suites, and the build without Gahalla

Source: [`02-full-test-suites.txt`](02-full-test-suites.txt), [`04-lab-build-without-gahalla.txt`](04-lab-build-without-gahalla.txt)

| Package | Type-check | Tests |
|---|---|---|
| engine | clean | 955 passed (66 files): the 941 before, plus 14 for hearing |
| db | - | 24 passed |
| mcp-server | - | 37 passed |
| lab | clean | 513 passed (11 files): the 511 before, plus one for speech reaching a frame and one for inventories reaching a frame |

The lab's tests cover the worker and protocol side of the new work. They do not cover the tab's drawing code; that was checked by the Gahalla-side tests below and by driving the built application.

With the Gahalla checkout made absent, the lab type-checks and builds; its page bundle is 1,954.91 kB. With Gahalla present it is 3,701 kB.

### 3. Hearing, tested without a model

Source: [`03-hearing-tests.txt`](03-hearing-tests.txt) — 14 of 14

- **Who hears.** A listener within earshot gets the words in its mind's input; one beyond earshot does not; a speaker does not hear itself. The night radius is used at night.
- **What the mind is given.** Newest first, at most 6, nothing older than 1,200 ticks. With nothing heard the prompt is byte-for-byte what it was before this change. With something heard, one section is added that names the speaker and says the words may be mistaken or untrue.
- **Not knowledge.** Heard free text never enters the knowledge store.
- **The person.** `sayAt` reaches exactly the beings inside the perception radius, with the right distances, and creates no phantom being, relationship, belief or story. The person's speaker id is -1; entity ids start at 1.
- **End to end.** Two beings in a real run whose minds are **test doubles defined in the test, with fixed words — not a model**. A says something addressed to B; it travels as a real speak action through the body, the event bus and the event pipeline; B's next input and prompt contain it; B's double answers only because it found it there; A's next input and prompt contain the answer. This is the sense in which the system is ready: the channel carries words mind to mind. It says nothing about any mind's ability to use them.

### 4. The run's world in blocks, the person, the inventory — tested without graphics

Source: [`05-gahalla-world-tests.txt`](05-gahalla-world-tests.txt) — 20 of 20

- **The run's ground.** The same terrain every time; water where the run says water; expected top material at a forest point and a mountain point. At true scale the block top is within one block of the run's height within one sampling cell (the run's height field has steps at lake edges and river banks that a 1.5 m grid cannot follow; plain error there reaches 1.87 m).
- **The run's things.** Every resource node drawn in a window is one of the run's nodes inside that window, standing on the block top: 1,827 nodes of 18 kinds for the test seed, and 40 animals at tick 300 (deer 17, hare 8, fish 7, boar 3, wolf 3, bear 1, crocodile 1).
- **Edits survive.** An edit made in one window is still applied at the same place after the window is rebuilt elsewhere and back; a replayed record gives the same ground.
- **The person.** Walking 20 s at 1.5 m/s covers 30 m; the body ends on a block top, stops at the run's wall, climbs one block and not two. An edit beyond 4 m is refused and records nothing.
- **Inventory.** A break adds exactly one unit of the removed block's material; a place removes one and is refused, recording nothing, without one; after 114 mixed edits the inventory computed from the record equals the live one; replay reproduces ground and inventory; reset empties it.

### 5. The packaged application

Source: [`packaged-check-log.txt`](packaged-check-log.txt), [`06-installer-build.txt`](06-installer-build.txt)

`YggdrasilLab-Setup-0.3.11.exe` built from commit `4a93cb1` with Gahalla commit `82bc009` beside it, 84,184,986 bytes, SHA-256 `9aba3bf2f6ebb877e4a4c4db18383b4c57df69c6e39f08a5f067776cfadab6d8`. Unsigned; Windows SmartScreen asks for confirmation.

The packaged application (not the development build) was started with an empty profile and reported `mind: reflex` at start and at the end. With two beings running:

- The ground view and the whole-world overview both drew.
- The person entered the world and said "Hello. Can you hear me?" at tick 143; the transcript recorded it as heard by #1828 at 3.0 m.
- One left-click within reach recorded one edit, and the person's blocks read "grass 1".
- Run on to day 6: #1828 carried nothing (as of day 4) and #1829 carried one seed (as of day 3); the transcript held six utterances by #1829, all the same fixed phrase, heard by #1828.

![Ground view at true scale, packaged v0.3.11](packaged-1-ground-view-true-scale.png)

![The whole run world as an overview: mountains, lakes, river, coast, forest](packaged-2-whole-world-overview.png)

![The person in the world, having spoken; the transcript shows who heard it](packaged-3-in-the-world-spoke.png)

![A removed block is now in the person's inventory](packaged-4-block-in-inventory.png)

![What each being carries after some days, from the run's own inventories](packaged-5-what-the-beings-carry.png)

Three screenshots taken during review in the development tree (version label v0.3.6 there):

![The whole world built from the run's regions, with its resource nodes](review-whole-world.png)

![The person beside being #1828 in the ground view](review-person-beside-being.png)

![Words spoken by the person, heard by #1828 at 9.8 m](review-heard-at-9-8-m.png)

### 6. Acceptance harness for the rest of the lab

Source: [`07-accept-log.txt`](07-accept-log.txt), [`accept-report.json`](accept-report.json)

The desktop application changed in this milestone, so the harness that drives the built application was run again: **10 of 12 checks pass**. `offers` and `perf` fail, the same two as in October and at Milestone 4. The harness does not cover the Voxel World tab; section 5 is the check for that.

## Research record for this iteration

**Question for this step.** Can words spoken in the world reach another mind by proximity alone — being to being, and person to being — and can the world a being lives in be shown and shared without inventing anything the run does not contain?

**What was observed.**
- Per being, in the review drive: the person's "Hello. Can anyone hear me?" was heard by #1828 at 9.8 m; a second sentence spoken after walking 103 m away was heard by no one.
- Over six simulated days the only words either being produced were #1829 saying "Stay near. It is safer together." six times, heard by #1828 at 86.9 m once and then at 0.5 m. That sentence is one of five fixed phrases in the built-in policy.
- In the same kind of run, #1828 carried one wood on day 3, nothing later that day, and one wood again on day 6; #1829 carried one seed from day 3.

**What cannot be concluded.** Nothing about language, understanding or conversation. The built-in policy ignores what it hears and never answers. The exchange in section 3 is between scripted test doubles. Whether a real mind does anything sensible with heard words is untested, and testing it needs a model call, which the project's own rules do not yet allow.

**How this falls short of the directive, stated plainly.**
- *Equal embodiment is partly met.* The person now has a body and an inventory and can no longer conjure blocks. But the person is still outside the run: the beings can hear the person and cannot see the body; the person cannot gather from the run's trees or give to a being; and beings cannot remove or place blocks (the run has a dig action; it is not yet forwarded to the block world).
- *A block edit still changes the picture only*, never the run. The run still simulates on its own plane and its minds do not know about blocks.
- *Two inventories of different things:* a being's holds the run's items (wood, seed, stone…); the person's holds block materials.
- *The edit record still lives in memory* and stores a tick but not which run.
- *Resource stock is not drawn:* a tree looks the same full or picked bare.
- *Not done from the hearing design:* linking an answer to the question it answers, and measuring how far outside words spread through a population.

**Research materials not yet produced.** The planned study with 30 human participants still has no protocol, consent material or measurement instrument, and no participant has been recruited. It needs institutional review before recruitment.

**Where this sits in the research plan.** The first planned experiment (a being learns unfamiliar materials) is still not built. This milestone is groundwork for it and for the later experiment on one being tracking what another does not know, which needs exactly this channel.

## Known problems carried forward

- Throughput at 1,000 beings is still about half its September value (158 steps per second in today's baseline run, on a machine that was also building).
- Continuous integration is red on GitHub because of one Linux-only database test.
- One engine test (`eval-blinding`, a statistical check on a random secret) failed once in a full run during development and passed on rerun; it is unrelated to this change.
- The link between the two repositories is a path to a neighbouring folder; the Gahalla file is not type-checked against the lab's interface from this repository.
- Rebuilding the ground window freezes the view for about 0.2–0.35 s.
- The engine's stone renders brown, so mountains read as earth.
- Nothing tests the structure meshes or the lighting without graphics; the lab's own tests do not cover the tab's drawing code.
- The dependency map and migration plan asked for on 30 November are still not done.

## Reproduce

```
pnpm install --frozen-lockfile
pnpm --filter @yggdrasil/engine baseline
pnpm --filter @yggdrasil/engine test
pnpm --filter @yggdrasil/engine exec vitest run test/hearing.test.ts --reporter=verbose
pnpm --filter @yggdrasil/lab typecheck
pnpm --filter @yggdrasil/lab test
pnpm --filter @yggdrasil/lab build
```

Without the Gahalla repository the build succeeds and the Voxel World tab reports that the checkout was not found. The installer on the release page includes it.

## Next

Forward the run's dig action to the block world so a being's own action changes a block; then the unknown-materials world for the first experiment.
