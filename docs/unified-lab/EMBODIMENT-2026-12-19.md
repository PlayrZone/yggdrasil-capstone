# The person as a body in the run — 2026-12-19

Milestone 6, eighth step of the unified lab. Until now the person in the Voxel World was a walker drawn by the
Gahalla view; the run did not know it existed. Now "Enter the world" puts a real body into the run, under the same
physical rules as every being.

## What was built

**Engine** (`packages/engine`)

- `Experiment.embodyPerson({ x, y, name? })` → entity id, or `null` when the point is not finite or is deep water
  (the point is clamped to the world first). `Experiment.removePerson(id)`. `Experiment.people` (read-only set).
- `Experiment.commandPerson(id, intent)` → `{ accepted: true }` or `{ accepted: false, reason }` with reasons
  `not-a-person`, `dead`, `nothing-to-say`, `not-an-act-of-this-world`. One intent at a time; it replaces the body's
  current plan. Speak takes `text` and becomes the world's own Say act with an `inform` utterance.
- `Runtime.applyPersonPlan` sends the intent through the same path as a mind's plan: `liftPlan` → the run's gate
  (`admitIntent`) → `encodePlan` → `body.setPlan`. The shared tail is `Runtime.handToBody`, which `applyPlan` now
  also uses (same steps, same order — the four baseline fingerprints did not move).
- Every enter, leave and command (accepted or not) is written to the scaffold ledger with its tick
  (`ScaffoldLedger.person`, `PersonLedgerEntry`). The summary carries `people` only when there is at least one
  entry, so person-less recordings are byte-identical. `Experiment.personLog()` returns it; replaying the log onto the
  same seed gives the same fingerprint (test g).
- `hearersOf` now includes people, flagged `person: true`. New read-only `seenBy(personId)`: the beings (with minds)
  whose perception radius includes the person now, with distances.

**Lab worker** (`packages/lab/src/renderer/sim`, protocol 4)

- Commands `enter {x, y}`, `leave`, `person {intent}`; reply `person-answer {command, accepted, reason?}`.
- Frames carry `person` (id, interpolated position, alive, the run's needs, health, sick, what it is doing, seen-by
  with distances), `personEvents` (the run's words for the person's acts and refusals, and acts done to it),
  and `nodeStock` (stock changes). The person's inventory goes in the ordinary `inventories` list.
- The world message's resources gain each node's entity id and stock.
- Speech from the body is an ordinary utterance from its id, marked `byPersonBody`; hearers may include the person.

**View** (Gahalla `packages/boot/src/lab`) and **tab** (`packages/lab/src/renderer/voxel`)

- The view-side walker is gone. `setPerson` draws the body where the run says; `moveTarget` turns W A S D into a
  point 4 m ahead (camera-relative) that the tab sends as MoveTo every 0.4 s while a key is held and the run runs,
  and Idle on release. Left-click on a resource node sends Gather; the run decides.
- A node the run reports at stock 0 is drawn as a low brown stump block (0.45 × 0.3 × 0.45 m).
- The tab shows the run's needs, what the body is doing, what it carries (Eat / Give buttons per item; Give goes to
  the nearest being by drawn position), who sees it, and what the run said about its acts.
- Block editing stays, labelled picture only; "Your blocks" is kept apart from the run inventory.

## How the person is represented

An ordinary entity with `Transform2D` and a `GahallianBody` made by `createGahallianBody` with every trait at 50,
named "Person". It has no mind, is not in `agentIds`, and is tracked in `Runtime.people`. So it is drawn and
perceived as a body, ages needs, sickens, sleeps, can be hunted, and dies of the same causes; it is absent from
population counts, reproduction, reports keyed by minds, and every instrument that iterates `agentIds`.

## Every place made safe (or checked) for a body without a mind

- `YggdrasilSystem.step` — iterates bodies only; `urgentOverride` may insert Eat for the person at critical hunger,
  as for a being. Checked, unchanged.
- `PerceptionSystem` (`worldViewFor`, `witnessesOf`) — the person is visible to beings; a person witness has no
  mind and is skipped by the event pipeline. Checked, unchanged.
- `EventPipeline` — witnesses without a mind are skipped (`minds.get`); the actor's story write and entombing use
  optional access. Checked, unchanged.
- `CoPresence` — iterates `agentIds`; the id map skips the person. Checked, unchanged.
- `Reproduction` — eligibility and alive counts come from `agentIds`. Checked, unchanged.
- Wildlife (classic and continent) — predators target any living `GahallianBody`, the person included. Intended.
- Activity tiles — a person can activate them. Accepted.
- Instruments (`beliefBehavior` and the rest) iterate `agentIds`/minds only. Checked, unchanged.
- Recorder / OutcomeTracker — keyed by open windows of minds. Checked, unchanged.
- Narration — uses `nameOf`; the person reads as "Person" (the lab feed renames it "you (your body in the run)").
- `RunCounters` — count the person's events too: its death enters `deathsByCause`, its gives count as exchanges.
  Documented, not changed.
- Relationships — beings open relationship records for the person's id, as for any body they meet. Accepted.
- `agentDetail(personId)` — returns the body (knowledge empty, archetype null). Test i.
- `hearersOf`, `seenBy`, `commandPerson` on a dead or removed person — return empty / `dead` / `not-a-person`.

## Limits

- Block edits are still picture only; the run never sees them.
- Movement in the run ignores height, obstacles and other bodies — for everyone, beings included.
- The built-in reflex policy does not answer the person in words; no model runs in this step.
- A gate refusal clears the body's current plan (setPlan with nothing), as it does for a being.
- Give in the tab targets the nearest being by drawn position; the run decides whether it is in range.
- Walk keys re-aim every 0.4 s of real time; at 1× the body covers 0.17 m/s, so walking at 1× is very slow.
