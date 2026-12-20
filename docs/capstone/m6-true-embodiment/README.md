# Milestone 6 — true embodiment and environmental interaction

**Build under evaluation:** Yggdrasil Lab **v0.3.12**, tag `milestone-6-true-embodiment`.
**Evidence taken at commit:** `c5591e7` (clean working tree), 19 December 2026, Windows 11, Node 24.13.1.
**Gahalla engine used:** private repository, local commit `3960d4f` (its code tree clean).
**No language model was called for anything on this page.** Every run used the built-in policy (`mind: reflex`). The path to a hosted model is built and tested with stand-ins, and **has never been run against the real provider** (see "What cannot be concluded").

## Scope, and what changed since Milestone 5

Milestone 5 ended with its shortfalls listed: the person was outside the run (the beings could hear the person but not see the body), a block edit changed the picture and never the run, the two inventories held different things, and no mind could answer in words. The scope for this milestone, [`DIRECTIVE-2026-12-19.md`](../../unified-lab/DIRECTIVE-2026-12-19.md), asked for five things: physical embodiment in one authoritative world, environmental interaction by both kinds of body, genuine communication, the foundation for the first learning experiment (unfamiliar materials), and laboratory tools. It is a proposed plan, not a course assignment text.

The work was done in seven steps, one at a time, each reviewed and re-run before the next began:

1. **A person is a body inside the run.** Seen by the beings, hungry, gathers, gives.
2. **One ground that the run owns.** Both kinds of body dig and place; others witness it.
3. **Conversation.** A being can be switched to a hosted language model, behind a fixed cap on calls.
4. **Movement obeys the ground and other bodies.** One rule for beings and the person.
5. **Unknown materials.** Six unfamiliar materials with a hidden effect, and a discovery report.
6. **Inspection.** Why a plan was chosen, every physical act and refusal, a being's goals and memories.
7. **Save, restore and export.** A restored run is proven identical or refused.

Still two beings in the lab, followed individually by id. Every new engine behaviour is behind an option that is off by default, so the earlier milestones' runs are untouched (section 1). The lab turns the options on, so **a lab run in this build is not one of the baseline runs**.

## What was built

| Piece | Where | What it does |
|---|---|---|
| The person's body | `packages/engine/src/runner` (`Interventions.ts`, `Experiment.ts`), note [`EMBODIMENT-2026-12-19.md`](../../unified-lab/EMBODIMENT-2026-12-19.md) | `embodyPerson`, `commandPerson`, `removePerson`. The body is an ordinary body of the run with no mind: it is perceived, gets hungry, and its commands go through the same gate as a being's plan. Every entry, exit and command is written to a ledger. |
| The ground | `packages/engine/src/world/GroundLayer.ts`, `worlds/forager/adapter.ts`, note [`GROUND-2026-12-19.md`](../../unified-lab/GROUND-2026-12-19.md) | A grid of 0.75 m cells the run owns. `Dig` takes a block (up to 8 deep) and gives stone or clay; `Place` puts down stone, clay or wood (up to 8 high). A being's view of the world includes ground changed near it, and it remembers digging and placing it saw. An emptied resource node is reported and drawn as a stump. |
| Conversation | `packages/engine/src/agent/AgentMind.ts`, `consciousness/prompt.ts`, `packages/lab/src/main/callGuard.ts`, note [`CONVERSATION-2026-12-19.md`](../../unified-lab/CONVERSATION-2026-12-19.md) | A model-driven being is asked again when it hears words (at most once every 30 ticks). Its prompt carries its recent talk with those near it, what it said to everyone, and things it was told and has not checked, marked as possibly untrue. Words heard never become knowledge. In the lab every call goes through one guard: 2,000 calls, counted on disk before the request is sent, and refused beyond that. |
| Movement | `packages/engine/src/body/YggdrasilSystem.ts`, note [`MOVEMENT-2026-12-19.md`](../../unified-lab/MOVEMENT-2026-12-19.md) | A step is refused onto ground more than 2 blocks higher or lower, or within 0.5 m of another living body. A refused straight step tries 45° and 90° turns. Twenty refused ticks in a row end the act with the reason "blocked". There is no pathfinding. |
| Unknown materials | `packages/engine/src/worlds/forager/unknownMaterials.ts`, `runner/instrument/discovery.ts`, note [`UNKNOWN-MATERIALS-2026-12-19.md`](../../unified-lab/UNKNOWN-MATERIALS-2026-12-19.md) | Six materials whose names are generated nonsense and whose effect when eaten comes from a hidden per-run table. Only the body reads the table. `discoveryReport()` gives, per being and material, what it gathered, ate and experienced, the rules it holds, and each rule graded against the table. |
| Inspection | `packages/engine/src/runner/decisions.ts`, `packages/lab/src/renderer/sim/inspection.ts`, `InspectionView.tsx`, note [`INSPECTION-2026-12-19.md`](../../unified-lab/INSPECTION-2026-12-19.md) | One record each time a plan is handed to a body: who decided (built-in policy, model, or the person), the trigger, needs, goals and plan at that moment. The built-in policy names which of its branches chose the plan. The lab keeps every physical act and refusal of the run with the engine's reason for each failure. |
| Save, restore, export | `packages/engine/src/runner/replay.ts`, `packages/lab/src/main/runFiles.ts`, note [`SAVE-EXPORT-2026-12-19.md`](../../unified-lab/SAVE-EXPORT-2026-12-19.md) | A save holds the run's options and everything that came in from outside, in order. Restoring replays it and compares fingerprint, ground edits and the sets of model-driven beings and people; any difference refuses the restore. Export writes the run's records as plain files. |
| The view | Gahalla repo, `packages/boot/src/lab/LabVoxelView.ts`, `LabBlockWorld.ts`, `LabWorldProps.ts` | The person's body is drawn where the run puts it. The view draws the run's ground edits and reports clicks to the run; it no longer keeps a block record or inventory of its own. |

The Gahalla engine is a separate, private repository. This repository holds the Yggdrasil engine, the lab, the Gahalla-side test output and screenshots. The installer contains Gahalla's code in compiled form. All assets are the project's own.

## Evidence

### 1. The existing engine's behaviour did not move

Source: [`baseline-summary.txt`](baseline-summary.txt), [`01-baseline-run.txt`](01-baseline-run.txt) — 20 of 20 checks

| Run | Fingerprint at Milestones 2 to 5 | Fingerprint today |
|---|---|---|
| classic-100 | `922a417770768a31:1954073` | `922a417770768a31:1954073` |
| continent-60 | `156665ab88e25915:2820819` | `156665ab88e25915:2820819` |
| classic-300 | `f4d7e97a06b6bae2:3357792` | `f4d7e97a06b6bae2:3357792` |
| classic-1000 | `8b8c3a71d8ead821:1980353` | `8b8c3a71d8ead821:1980353` |

These runs have every new option off. The table shows that adding the options changed nothing those runs compute. It says nothing about runs with the options on.

### 2. Suites, and the build without Gahalla

Source: [`02-full-test-suites.txt`](02-full-test-suites.txt), [`04-lab-build-without-gahalla.txt`](04-lab-build-without-gahalla.txt)

| Package | Type-check | Tests |
|---|---|---|
| engine | clean | 1,031 passed (77 files); 955 at Milestone 5 |
| db | - | 24 passed |
| mcp-server | - | 37 passed |
| lab | clean | 596 passed (16 files); 513 at Milestone 5 |

With the Gahalla checkout made absent, the lab type-checks and builds; its page bundle is 1,990.72 kB. With Gahalla present it is 3,756.40 kB.

### 3. The Milestone 6 tests, by name

Source: [`03-milestone-6-engine-tests.txt`](03-milestone-6-engine-tests.txt) — 76 of 76; [`03b-milestone-6-lab-tests.txt`](03b-milestone-6-lab-tests.txt) — 56 of 56. No test calls a model; where a mind has to speak, the test defines a stand-in with fixed words and says so.

- **The person's body.** It is perceived by beings in range and not beyond; commands are refused for the reasons a being's would be (too far, nothing carried); giving moves one item; the ledger lists every command.
- **The ground.** Digging gives one block and lowers the cell; placing needs the material; depth and height stop at 8; a being near an edit has it in its view and remembers seeing it; with the option off, the adapter, the prompt and the fingerprint are byte-for-byte what they were.
- **Conversation.** A stand-in mind that hears words is asked again and its answer reaches the speaker's next prompt; told things appear in the prompt as unchecked and never enter the knowledge store. The call guard refuses call 2,001, counts before sending, refuses when its counter file is unreadable, and writes no key to its log.
- **Movement.** A step up or down 2 blocks is allowed and 3 is refused; another body blocks; a short wall is walked round; "blocked" is reported after 20 refused ticks.
- **Unknown materials.** Names and table depend only on the option's seed; the table's values appear in no prompt, mind input, adapter declaration or memory; a body that eats each material gets exactly the table's effect; a stand-in made to eat a sickening material four times holds the rule "eating it is followed by sickness", graded true.
- **Decisions.** The record's plan equals the plan the body holds; attaching a listener does not change the fingerprint; every plan of the built-in policy in a 100-being run carries one of its 18 branch labels.
- **Replay.** A save taken mid-run with a person (enter, walk, gather, dig, place, give, speak, leave) and unknown materials restores to the same fingerprint, and both runs stay identical when continued. A save with one command removed is refused. Recorded model replies are replayed with zero calls to the backend.

### 4. Three measurements made before a rule was turned on

These are single runs of the built-in policy. They are reported, not interpreted.

**Movement rule, 100 beings, 100 days, two seeds** ([`MOVEMENT-2026-12-19.md`](../../unified-lab/MOVEMENT-2026-12-19.md)). A first rule (1 block up, 2 down) let bodies walk down natural river banks and never climb back; both populations died out sooner, and it was rejected. With equal limits of 2:

| Seed | Rule off | Rule on |
|---|---|---|
| move-a | extinct on day 38 | extinct on day 97 |
| move-b | 319 alive at day 100 | 319 alive at day 100 |

Neither seed is worse with the rule on. Two seeds cannot show that the rule helps. A cost was visible: on move-b most refused steps came from other bodies, 24 beings had barely moved in the last 200 ticks of the run, and starvation deaths rose from 432 to 568.

**Unknown materials, 100 beings on the built-in policy** ([`UNKNOWN-MATERIALS-2026-12-19.md`](../../unified-lab/UNKNOWN-MATERIALS-2026-12-19.md)). The population died out on day 61 (a control without the option died out on day 56). Over 1,522 being-days with an unfamiliar node in view: 0 gathered, 0 eaten, 0 rules formed. The built-in policy only eats from a fixed list.

**Restore time** ([`SAVE-EXPORT-2026-12-19.md`](../../unified-lab/SAVE-EXPORT-2026-12-19.md)), one measurement each:

| Beings | 1 day | 10 days | 50 days |
|---|---|---|---|
| 2 | 0.2 s | 1.2 s | 6.3 s |
| 100 | 0.9 s | 8.3 s | 47.5 s |

### 5. The packaged application

Source: [`packaged-check-log.txt`](packaged-check-log.txt), [`06-installer-build.txt`](06-installer-build.txt)

`YggdrasilLab-Setup-0.3.12.exe` built from commit `c5591e7` with Gahalla commit `3960d4f` beside it, 84,197,119 bytes, SHA-256 `e092444125db50b827de8997c714ef98f7fa6c6710803bf0910b7c613fb9741f`. Unsigned; Windows SmartScreen asks for confirmation.

The packaged application was started with an empty profile and no key. It reported `mind: reflex` and "model calls: 0 of 2,000 used" at start and at day 3, and its home folder was empty at the end (no call counter, no call log). The choice "language model" was disabled with the reason "no API key is saved, so no language model can be called". With two beings (run seed `m6-packaged-run`, materials seed `m6-packaged`):

- **Seen.** After "Enter the world": "Seen by … #1828 (Eskeisk) at 1.5 m"; later 17.3 m, 64.0 m, then "no one".
- **Gathering.** "tick 200: you — gathered berry"; from 7.5 m away, "could not gather: too far (the run's reach is 2.5 m)".
- **Ground.** "dug a block of stone out of the ground (level now -1)", then "placed a block of stone (level now 1)". The hole and the block are drawn.
- **A being noticed.** Eskeisk's memories afterwards include "PlacedBlock · saw it · stone" (five times) and "DugGround · saw it · stone".
- **A body in a hole.** The body stood in a trench 2 blocks deep, drawn with only head and shoulders above the grass.
- **A refused step.** On top of a column 3 blocks high the lab showed "could not move: blocked — the straight way was refused 20 ticks in a row (ground more than 2 blocks higher or 2 blocks lower, the world's wall or another living body)".
- **An unfamiliar material.** "gathered fufutu", "ate fufutu"; the report read "gathered 1, ate 1, hunger change from those meals 0". No hidden property was on the page until the researcher control was used; then all six appeared.
- **Why a plan.** For Eskeisk: "decided by the built-in policy (trigger: planCompleted)", "branch of the policy that chose it: nothing pressing: explore".
- **Three days.** Each being gathered and ate twice (berry, tuber). Neither dug or placed anything. Eskeisk spoke four times, each marked "the built-in policy's line, not a model's".

**Not confirmed on screen:** a step refused when walking from level ground at a pit 3 deep or a wall 3 high. The single column was walked round, and the pit that was dug turned out to be in a neighbouring cell. The refusal seen was the one on top of the column.

Save, restore and export use the system's file dialogs, which a script cannot operate in a packaged build. They were driven on the unpackaged build of the same commit, with a test-only setting that answers the dialogs from a folder: "Saved at tick 2677 (day 2)", new world, then "Restored and verified identical at tick 2677 (day 2). The run is paused." The two holes were drawn again and the body carried the same 2 stone. Export wrote 8 files; a search of all of them for the hidden effects found none, and the manifest says the table was withheld.

![Start: two beings, unknown materials on, mind: reflex, 0 of 2,000 calls](packaged-01-start.png)

![The whole run world as an overview](packaged-03-whole-world-overview.png)

![The person's body gathered a berry from the run's bush](packaged-04-gathered-berry.png)

![A hole dug and a block placed by the person's body, drawn from the run's ground](packaged-06-hole-and-placed-block.png)

![The body standing in a trench two blocks deep](packaged-07-body-standing-in-2-deep-trench.png)

![On a column three blocks high: the run refuses the step and says why](packaged-08-step-refused-on-3-high-pillar.png)

![An unfamiliar material eaten; the report shows the outcome, the hidden table stays hidden](packaged-10-ate-fufutu-discovery-report-hidden.png)

![The researcher control on: the hidden table](packaged-11-reveal-on-hidden-table.png)

![Inspecting a being: goals, plan, why this plan, decisions](packaged-12-inspector-being-why-this-plan.png)

![Inspecting the person's body: no mind; its decisions are the person's commands](packaged-13-inspector-your-body.png)

![Unpackaged build: a saved run restored and verified identical, holes drawn again](dev-13-restored.png)

![Unpackaged build: the exported files](dev-14-exported.png)

### 6. Acceptance harness for the rest of the lab

Source: [`07-accept-log.txt`](07-accept-log.txt), [`accept-report.json`](accept-report.json), [`07b-roster-reruns.txt`](07b-roster-reruns.txt)

**9 of 12 checks pass** in the full run. `offers` and `perf` fail as in every milestone since October. `roster` failed for the first time: 34 of 36 clicks selected the row aimed at. Run alone three times at the same commit it passed, 36 of 36 each time. The full run started right after the installer build on a busy machine; whether that or this milestone's larger inspector panel is the cause is not established. The harness does not cover the Voxel World tab; section 5 is the check for that.

### 7. Gahalla side

Source: [`05-gahalla-world-tests.txt`](05-gahalla-world-tests.txt) — 16 of 16 (20 at Milestone 5: the tests of the view's own block record and inventory were removed with that code, and tests of drawing the run's ground, body and stumps were added).

## Research record for this iteration

**Question for this step.** Can a person and a being share one world with the same physical rules — so that each can change it and the other can notice — and can the laboratory show what a being experienced, why it acted, and whether a rule it holds is true, without telling the being anything?

**What was observed.**
- Per being, in the packaged drive: #1828 perceived the person's body at 1.5 m and lost it beyond its range; it formed six memories of the person digging and placing, as things it saw.
- Over three simulated days neither being dug, placed or touched an unfamiliar material. Each gathered and ate two familiar foods.
- The person's body, left alone, reached hunger 100 and health 76.5 by day 3 and ate its own berry at critical hunger: it is subject to the run's needs.
- In a 100-being run the built-in policy never gathered or ate an unfamiliar material in 1,522 being-days of having one in view.

**What cannot be concluded.**
- *Nothing about conversation with a real model.* Every exchange in the tests is between stand-ins with fixed words. The guard, the prompt sections and the labelling are tested; the request to the hosted provider has never been sent. Until it has, "genuine communication" in the scope is built and unproven.
- *Nothing about discovery.* No being has learned anything about an unfamiliar material. The rule "eating it is followed by sickness" was formed by a stand-in that was made to eat. The built-in policy does not try new things, and no behaviour was added to make it, because whether a mind chooses to experiment is the experiment.
- *A gap the experiment must close first:* the engine can form a per-material rule for sickness but none for nourishment, because the learner that tracks need changes ignores which thing was eaten.
- *The movement numbers are two seeds.* They support "not worse", and nothing more.

**How this falls short of the scope, stated plainly.**
- *Beings have not yet been seen to act on the ground in the lab.* They can dig and place: a test has a being dig through the same path its policy uses, and the lab draws any cell the run reports. In the two-being runs driven for this page neither being dug or placed. "If a Gahallian digs a hole, I should be able to see that hole" is therefore shown by test and by the person's digging, not yet by a being digging on screen.
- *A being is told that ground changed, not what changed:* its prompt carries a count of changed spots.
- *Transfers* are one item at a time, to a body within 3 m; there is no trade.
- *Trees, animals and structures do not block movement;* only ground height and living bodies do.
- *Save and restore replays the run from the start,* so restoring 50 days of 100 beings takes about 48 s. Six older researcher interventions (such as granting items) are not journalled, and a run that used one refuses to save.
- *The call cap is a file.* Deleting it or changing the lab's home folder resets the count.
- *A recording does not yet state which of the new options were on.*

**Research materials not yet produced.** The planned study with 30 human participants still has no protocol, consent material or measurement instrument, and no participant has been recruited. It needs institutional review before recruitment. How discovery will be scored (the measures for the first experiment) is not yet written down.

**Where this sits in the research plan.** This milestone is the foundation of the first planned experiment (a being learns unfamiliar materials). The experiment itself is the next milestone.

## Known problems carried forward

- Clicking the floor of a hole usually digs the neighbouring cell; clicking the body digs a cell that cannot be seen; a drag to turn the camera can count as a dig. Each of these is now a real change to the run.
- Placed stone is drawn brown (the engine's stone texture), and digging grass gives "stone".
- The inspector says "the latest 14 kept" and lists 8.
- The inspector's memory lines for digging and placing it saw do not show who did it.
- The saved or exported path overflows the side panel; after a restore, "The run says" is empty.
- The person's "you" label can overlap a being's label.
- The whole-world overview does not draw ground edits; a hole deeper than the drawn volume is clipped.
- Which lines are a model's is decided by exact text match with the reply.
- Throughput at 1,000 beings is still about half its September value (134 steps per second in today's baseline run, on a machine that was also building).
- Continuous integration is red on GitHub because of one Linux-only database test.
- One engine test (`eval-blinding`) has failed once at random in the past and passed on rerun.
- The link between the two repositories is a path to a neighbouring folder.
- The dependency map and migration plan asked for on 30 November are still not done.

## Reproduce

```
pnpm install --frozen-lockfile
pnpm --filter @yggdrasil/engine baseline
pnpm --filter @yggdrasil/engine test
pnpm --filter @yggdrasil/engine exec vitest run test/embodiment.test.ts test/ground.test.ts test/conversation.test.ts test/movement.test.ts test/unknown-materials.test.ts test/decisions.test.ts test/replay.test.ts --reporter=verbose
pnpm --filter @yggdrasil/lab typecheck
pnpm --filter @yggdrasil/lab test
pnpm --filter @yggdrasil/lab build
```

The whole evidence run is [`run-evidence.sh`](run-evidence.sh). Without the Gahalla repository the build succeeds and the Voxel World tab reports that the checkout was not found. The installer on the release page includes it.

## Next

Send the first real request to the hosted model from the lab (a key typed in by the owner, inside the 2,000-call cap) and record what comes back. Then the first experiment: write down how discovery is scored, give the nourishment learner the material's name, and run a mind that can choose to try an unfamiliar material.
