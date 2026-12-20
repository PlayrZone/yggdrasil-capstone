# Yggdrasil Lab

## COS650 Capstone — Milestone 6: true embodiment and environmental interaction

- **Build under evaluation:** Yggdrasil Lab **v0.3.12**, tag [`milestone-6-true-embodiment`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-6-true-embodiment). Installer: [YggdrasilLab-Setup-0.3.12.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-6-true-embodiment/YggdrasilLab-Setup-0.3.12.exe) (Windows, unsigned).
- **New in the engine (each behind an option that is off by default):** a person's body inside the run; a ground the run owns that both kinds of body dig and build on; conversation for model-driven beings; movement that obeys the ground and other bodies; six unfamiliar materials with a hidden effect and a discovery report; a record of why each plan was chosen; save and restore by replay, verified identical or refused. Design notes: [`docs/unified-lab`](docs/unified-lab/) (the files dated 2026-12-19).
- **New in the lab:** your body is seen by the beings, gathers from the run's trees and gives to a being; digging and placing change the run; a per-being switch to a hosted language model behind a fixed cap of 2,000 calls; an inspector (goals, plan, why this plan, interactions, memories); unknown materials with a researcher-only reveal; Save, Restore and Export.
- **Evidence and research record:** [docs/capstone/m6-true-embodiment](docs/capstone/m6-true-embodiment/README.md).
- **Project management:** [Trello board](https://trello.com/b/JwO9UkwO/yggdrasil-cos650-capstone-week-2-nov-2026).
- **Not claimed:** no model was called for the evidence and the hosted-model path has never been run against the real provider; no being has discovered anything about an unfamiliar material; in the lab's two-being runs no being has yet dug or placed a block; the movement comparison is two seeds.

## COS650 Capstone — Milestone 5: a shared world, hearing, inventories

- **Build under evaluation:** Yggdrasil Lab **v0.3.11**, tag [`milestone-5-shared-world`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-5-shared-world). Installer: [YggdrasilLab-Setup-0.3.11.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-5-shared-world/YggdrasilLab-Setup-0.3.11.exe) (unsigned; Windows SmartScreen asks to confirm).
- **New in the engine:** hearing. What a being hears in words now reaches its mind, and a person can speak into the world and be heard by proximity. Code: [`packages/engine/src`](packages/engine/src/), tests [`packages/engine/test/hearing.test.ts`](packages/engine/test/hearing.test.ts), design note [docs/unified-lab/HEARING-2026-12-12.md](docs/unified-lab/HEARING-2026-12-12.md).
- **New in the lab's Voxel World tab:** the block world is now the run's own world (its regions, its resource nodes as trees and rocks, its animals); a ground view at true scale; a body for the person ("Enter the world"); a Say box and a transcript of who heard what at what distance; what each being carries; and an inventory for the person, so a removed block goes somewhere.
- **Evidence and research record:** [docs/capstone/m5-shared-world](docs/capstone/m5-shared-world/README.md).
- **Project management:** [Trello board](https://trello.com/b/JwO9UkwO/yggdrasil-cos650-capstone-week-2-nov-2026).
- **Not claimed:** no trained model exists and no model was called; the built-in policy has no language and does not answer; the exchange between two minds is proven with scripted test doubles only; beings cannot see the person or change blocks; no learning result.

## COS650 Capstone — Milestone 4: the laboratory world inside the lab

- **Build under evaluation:** Yggdrasil Lab **v0.3.10**, tag [`milestone-4-block-world`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-4-block-world). Installer: [YggdrasilLab-Setup-0.3.10.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-4-block-world/YggdrasilLab-Setup-0.3.10.exe) (unsigned; Windows SmartScreen asks to confirm).
- **Scope change, documented:** the Gahalla engine is to become a block-building sandbox that is the research laboratory, shared by people and artificial-life individuals. Directive: [docs/unified-lab/DIRECTIVE-2026-12-05.md](docs/unified-lab/DIRECTIVE-2026-12-05.md).
- **New in the lab:** a **Voxel World** tab, [`packages/lab/src/renderer/voxel`](packages/lab/src/renderer/voxel/) — the lab's own run on a block world; each being has a block body; a person can remove and place blocks; every edit is recorded and replays to the same world. The Population control now goes down to 2.
- **Evidence and research record:** [docs/capstone/m4-block-world](docs/capstone/m4-block-world/README.md).
- **Project management:** [Trello board](https://trello.com/b/JwO9UkwO/yggdrasil-cos650-capstone-week-2-nov-2026).
- **Not claimed:** only a person can edit; there is no inventory; the beings do not know the world has blocks; no conversation with a human; no learning result.

## COS650 Capstone — Milestone 3: unified research laboratory, first slice

- **Build under evaluation:** Yggdrasil Lab **v0.3.9**, tag [`milestone-3-unified-lab`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-3-unified-lab). Installer: [YggdrasilLab-Setup-0.3.9.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-3-unified-lab/YggdrasilLab-Setup-0.3.9.exe) (unsigned; Windows SmartScreen asks to confirm).
- **Scope change, documented:** the Gahalla voxel engine becomes the physical world and research laboratory; Yggdrasil stays the mind. Directive: [docs/unified-lab/DIRECTIVE-2026-11-30.md](docs/unified-lab/DIRECTIVE-2026-11-30.md).
- **New code:** the host bridge, [`packages/engine/src/host`](packages/engine/src/host/) — a physical world supplies the ground and owns the clock; the run is otherwise untouched.
- **Evidence and research record:** [docs/capstone/m3-unified-lab](docs/capstone/m3-unified-lab/README.md) — two beings followed individually on a Gahalla voxel world, the bridge tests, and proof that the existing engine's behaviour did not move.
- **Project management:** [Trello board](https://trello.com/b/JwO9UkwO/yggdrasil-cos650-capstone-week-2-nov-2026).
- **Not claimed:** the ground does not yet affect what a being does; no conversation with a human, no inspector, no learning result.

## COS650 Capstone — Milestone 2 (November 2026): verified research baseline

**Student:** Hakim Corner · **Project:** Yggdrasil — artificial-civilization research; the first question is whether one being can learn an unfamiliar world.

- **Build under evaluation:** Yggdrasil Lab **v0.3.8**, tag [`milestone-2-baseline`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-2-baseline). Installer: [YggdrasilLab-Setup-0.3.8.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-2-baseline/YggdrasilLab-Setup-0.3.8.exe) (unsigned; Windows SmartScreen asks to confirm).
- **Evidence page:** [docs/capstone/m2-baseline](docs/capstone/m2-baseline/README.md) — test suites, three seeded scenarios, same-seed repeat checks, the mind/world boundary tests, what "communication" is today, and one earlier figure that did not reproduce.
- **New code:** the research-baseline runner, [`packages/engine/baseline`](packages/engine/baseline/) — `pnpm --filter @yggdrasil/engine baseline`. No language model is called.
- **Scope change, documented:** the project moved from "a mind for NPCs" to research on one developing mind first; see the note at the top of [docs/rework/CAMPAIGN.md](docs/rework/CAMPAIGN.md). The sections below are the earlier October milestones, kept as history.
- **Project management:** [Trello board](https://trello.com/b/JwO9UkwO/yggdrasil-cos650-capstone-week-2-nov-2026).
- **Not claimed:** discovery of unfamiliar materials (M02), practiced skills (M03), understanding another being (S01) and teaching (C01) are not built yet.

## COS650 Capstone — Milestone 2 (October build, superseded)

- **Build under evaluation:** Yggdrasil Lab **v0.3.7**, tag [`milestone-2`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-2) — branch tip, engine 931 / lab 511 / MCP 37 tests, all type-checks clean. Installer: [YggdrasilLab-Setup-0.3.7.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-2/YggdrasilLab-Setup-0.3.7.exe).
- **New since Milestone 1 (code):** the lab's automated acceptance harness (`pnpm --filter @yggdrasil/lab accept`) that drives the built Electron app with real input and checks it against ground truth — currently **10 of 12 checks pass** ([report](docs/capstone/accept-report-m2.json); `offers` and `perf` still failing); a renderer health probe (shader / console / window errors); occupied shelters drawn solid with a roof chip as the reading; first pass of the place-handle performance fix.
- **New since Milestone 1 (data analysis):** [What the Beings Learned](docs/capstone/data/What-the-Beings-Learned.html) — a data page built from the research database and corpus (knowledge growth, belief life-cycle, the mined rules, the apprenticeship A/B, a real recorded prompt, the thought corpus); the underlying [data sheets](docs/capstone/data/sheets/) exported from `research.db` (metrics per day, rules held at day 20, belief status, events by type, 2,119 corpus thoughts).
- **Project management:** [GitHub milestones and issues](https://github.com/PlayrZone/yggdrasil-capstone/milestones).

## COS650 Capstone — Milestone 1

**Student:** Hakim Corner · **Area:** Artificial Intelligence · **Project:** Yggdrasil — a world-grounded mind for NPCs (artificial-life engine + Electron lab).

- **Build under evaluation:** Yggdrasil Lab **v0.3.6**, tag [`milestone-1`](https://github.com/PlayrZone/yggdrasil-capstone/releases/tag/milestone-1) — the last fully verified commit (engine 927 / lab 499 / MCP 37 tests, all type-checks clean).
- **Installer (Windows):** [YggdrasilLab-Setup-0.3.6.exe](https://github.com/PlayrZone/yggdrasil-capstone/releases/download/milestone-1/YggdrasilLab-Setup-0.3.6.exe) — unsigned; Windows SmartScreen will ask to confirm.
- **Project write-up:** [docs/capstone/Yggdrasil-capstone-breakdown.pdf](docs/capstone/Yggdrasil-capstone-breakdown.pdf) (research question, doctrine, architecture, methodology, results, evaluation design, roadmap).
- **Live engineering log:** [docs/rework/CAMPAIGN.md](docs/rework/CAMPAIGN.md) — every item, decision and review verdict; hostile-review reports under [docs/rework/reviews](docs/rework/reviews).
- **Run from source:** `pnpm install` → `pnpm --filter @yggdrasil/lab dev` (Electron lab) · tests: `pnpm -r test`.
- Commits after `milestone-1` on `main` are work in progress and may not pass tests; the tag is the evaluated state.

**Artificial-life & emergent-civilization research engine and desktop lab.**

A standalone scientific platform for studying whether autonomous synthetic
beings — **Gahallians** — placed in a persistent physical world can learn from
experience, form knowledge, share it, adapt, and eventually build social
structures or civilization **without being programmed to**.

This is **not** a game, an NPC system, or a scripted civilization simulator.
It does **not** depend on the Gahalla engine (it may connect to it later).

## The loop

```
World Physics → Body → Experience → Memory → Machine Learning
→ Knowledge → LLM Consciousness → Action → World Physics
```

The engine knows the world's physical laws (resources have *properties*, never
recipes). The Gahallians do not — they must discover them.

## Packages

- `packages/engine` — `@yggdrasil/engine`: world physics, bodies, needs,
  perception, memory, learning, knowledge, consciousness interface, events,
  experiment runner. **Self-contained** (own ECS/math; no external engine).
- `packages/lab` — `@yggdrasil/lab`: the Electron desktop **observatory**.
- `packages/mcp` — `@yggdrasil/mcp-server`: controlled research + engineering
  access for Claude (read-first; mutations allowlisted; no arbitrary shell).
- `packages/db` — research-database schema + recorder (every run is a record).
- `packages/home` — `@yggdrasil/home`: the shared lab home (`~/.yggdrasil-lab`)
  — paths, the activity feed, and the shared reports. One implementation used
  by both the lab and the MCP server.

## Running tests on a shared machine

This repo is developed on a box that other people (and games) are using, so the
test suites are polite by default: every `vitest.config.ts` caps the pool at
**4 workers** (min 1) instead of vitest's default of one worker per core. Set
`YGG_TEST_WORKERS` to change it — `YGG_TEST_WORKERS=2 pnpm --filter
@yggdrasil/home test` for an even lighter run, or `YGG_TEST_WORKERS=max` (or
`0`) on CI or a machine you have to yourself to restore vitest's default.
Anything empty or non-numeric falls back to 4. Please run full suites **one
package at a time** (`pnpm --filter <pkg> test`) rather than `pnpm -r test`,
which starts every package's pool at once.

## Anti-NPC doctrine

No roles, jobs, factions, leaders, governments, kingdoms, or religions are ever
assigned. They may emerge through behavior and knowledge transfer. The lab only
*labels* observed patterns ("behaves like a gatherer") — analysis-side, never
written back into the simulation.

## Status

Y0 — design & scaffold. Engine ported standalone from the Gahalla prototype;
lab / mcp / db / CI being stood up. See `docs/`.
