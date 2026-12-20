# Save, restore and export — 2026-12-19

A lab run can be saved, restored and exported. No world state is ever written down: a save is the recipe for a run, and a restore re-cooks it and proves the result is the same run, or refuses it.

Code: `packages/engine/src/runner/replay.ts` (format, recording and replay), `packages/engine/src/runner/fingerprint.ts` (the run fingerprint, moved out of `test/`), the journal in `Experiment.ts`, the lab worker (`renderer/sim/host.ts`: `saveRun`, `restore`, `exportFiles`), main (`main/runFiles.ts`), and the "Save run… / Restore a save… / Export run data…" row in `App.tsx`.
Tests: `packages/engine/test/replay.test.ts`, `packages/lab/test/simSave.test.ts` and `packages/lab/test/runFiles.test.ts`.

## 1. The save file (`yggdrasil-run-save`, version 1)

This is one JSON object with exactly these fields:

| field | what |
|---|---|
| `format`, `version` | `"yggdrasil-run-save"`, `1`. Any other version is refused. |
| `engineVersion`, `host` | `ENGINE_VERSION` and who wrote it (e.g. `yggdrasil-lab 0.3.6`). They are informational only: identity is proven by the fingerprint, not by version strings. |
| `options` | The run's `ExperimentOptions` exactly as created, minus `mindBackend`, `now` and `recording`. Included: seed, agentCount, sharedGround, groundCellSize/BlockHeight, groundMovement, conversation, unknownMaterials. |
| `model` | `{ modelId }` when the run had a model backend, else `null`. |
| `tick` | The save tick. |
| `inputs` | Every outside input that changed the run, in call order, each with the tick it took effect. |
| `thinks` | Every model backend call: being, askedTick, attempt (0 or retry 1), settledTick, afterInputs, and either the raw `reply` text or the `failure` text (`fatal` if it was a program error). |
| `check` | The fingerprint at the save tick, a digest of the ground edits, the model-driven set and the people's-body set. |

The parser (`parseRunSave`) checks every field at every level. It refuses unknown fields, wrong types and over-size values, using `SAVE_LIMITS`: strings up to 256 KiB, 1e6 inputs, 1e4 thinks and 1e5 agents. Main also caps the file at 32 MiB (`RUN_SAVE_MAX_BYTES`) before it reads it.

A save never contains a key, settings, or call-log entries such as prompts, timings or the guard count. It does contain each model call's raw reply text, because a replay needs it. That is the one piece of call content a save carries.

## 2. What is replayed

Inputs are journalled by `Experiment` as they happen. Only calls that changed the run are kept.

- **Person:** enter, leave and every command (Gather, MoveTo, Dig, Place, Give, Speak, …). These are taken verbatim from the person ledger entries. On replay, the ledger's recorded outcome is checked: the same body id on enter, and the same accepted/refused result per command. The ledger alone was not enough, because it lacks ordering against other kinds of input, so the journal keeps one ordered list.
- **Switching a being to the model** (`makeConscious`, when accepted).
- **Words from outside** (`sayAt`: text, place, optional target).
- **Ideas** (`giveIdea`: text, target, how many it reached; the count is checked on replay).
- **Model replies:** see §3.

These interventions are **not** journalled: `provisionNeeds`, `grantItems`, `relocate`, `authorEvent`, `seedMyth`, `seedRecipe`. Using any of them marks the run (`replayBlocker`), and saving it is then refused with that name. The lab UI does not call them today.

## 3. Model replies: replayed, with zero backend calls

`JournaledBackend` wraps the run's backend. During a live run it records each call and when it settled: the run tick and the number of inputs already applied.

During a restore it holds every call. The replay driver releases each recorded answer at its recorded tick, after its recorded number of inputs, in recorded order, one per macrotask, so the engine takes it in exactly where the live run did.

If the replay asks for a call that is not in the record, that is a divergence. The call is answered with a fatal error, the live backend is never touched, and the restore is refused.

Only after the fingerprint matches does the backend `goLive()`. From then on:

- with a key, new thinks go to the real model through the call guard as usual;
- with no key, they fail with `NO_MODEL` and the built-in policy carries the being.

The lab says which of these applies when it reports the restore.

A save is refused while a think is in flight. The lab first pauses the run and waits up to 30 s for in-flight thinks to land (`settleCognition`).

## 4. How identity is proven

The replay advances in chunks of 240 ticks, stopping at every input tick and every reply-landing tick. At the save tick it requires all of the following:

- no recorded call left unreleased;
- no divergence;
- no live call;
- no pending think;
- `saveCheckOf(restored)` equal to `save.check`: fingerprint, ground digest, model-driven set and people set.

The ground, model-driven and people checks are there because `fingerprintOf` walks entities, minds, counters and the event log, but not ground edits or those two sets.

If any requirement fails, the run is disposed. The lab shows "Restore REFUSED", both fingerprints and the list of differences, and the world stays empty.

A replay posts progress (ticks done of total) and can be cancelled. Cancelling disposes the half-built run.

Tests:

- **Engine.**
  - A person session (enter, gather, walk, dig, place, give, speak, outside words), saved at tick 733 and restored, is verified.
  - Both runs, continued with the same further inputs (walk, speak, leave) to tick 1633, keep equal fingerprints and person logs.
  - A save with the Dig removed is refused, with a fingerprint mismatch and a ground mismatch.
  - Version+1 and unknown top-level or nested fields are refused.
  - `grantItems` blocks the save.
  - A model run whose test double fails some calls and returns invalid replies for others replays with 0 live calls, is verified, and stays equal when continued. A tampered reply is refused, with 0 live calls.
- **Lab:** the same through the worker host, plus the model case with a fake main (0 `llm-request`s during the replay), the IPC guards, and the export.

## 5. Restore timings

Measured through the lab's sim host (its listeners attached as in the lab), unknown materials on, 0.75 m ground, a person who gathered and dug, no model. Machine: Ryzen 9 9950X3D, node 24. "Run" is the time the original run took to reach the save tick (headless, same host).

| beings | days | save tick | save size | run | restore | result |
|---|---|---|---|---|---|---|
| 2 | 1 | 2 400 | 861 B | 0.1 s | 0.2 s | verified |
| 2 | 10 | 24 000 | 862 B | 1.2 s | 1.2 s | verified |
| 2 | 50 | 120 000 | 863 B | 4.9 s | 6.3 s | verified |
| 100 | 1 | 2 400 | 863 B | 0.7 s | 0.9 s | verified |
| 100 | 10 | 24 000 | 865 B | 9.2 s | 8.3 s | verified |
| 100 | 50 | 120 000 | 867 B | 43.4 s | 47.5 s | verified |

A restore costs about as much as running the run again. It is one measurement per row, on a shared machine. Inside the Electron worker, frames and stats also run during the replay; that cost was not measured. The scratch script lives outside the repo.

## 6. Export ("Export run data…")

Main asks for a folder and writes into a new subfolder, `yggdrasil-run-export-<UTC stamp>`. Only these names may be written, each at most once, and a manifest is required. All files together are capped at 256 MiB (`EXPORT_MAX_BYTES`).

| file | content | cap |
|---|---|---|
| `manifest.json` | Format/version, lab and engine versions, seed and creation options, model id, ticks covered, the fingerprint check at export, model request count (sent from this run; replies counted), hidden-table status, and for each file what it is, its entry count, cap and dropped count. | — |
| `decisions.jsonl` | Every decision record (needs, goals, plan, source). | 100 000 newest (`DECISION_RECORD_CAP`); drops counted |
| `interactions.jsonl` | Every physical act or refusal. | 200 000 (`INTERACTION_RECORD_CAP`, existing); drops counted |
| `conversation.jsonl` | Tick, day, speaker, speech act, target, words, hearers, and source: `model`, `built-in policy`, `person (body in the run)` or `person (outside the run)`. | 100 000 (`CONVERSATION_RECORD_CAP`); drops counted |
| `ground-edits.jsonl` | Each edited cell now: x, y, dug, placed. | none (the run bounds it) |
| `person-log.jsonl` | The person ledger (enter/leave/commands with outcome). | none |
| `beings.json` | Every body: alive, model-driven, needs, health, inventory, knowledge rules (status, origin, confidence, evidence, testimony source), testimony, things told in words. | none |
| `discovery.json` | Only with unknown materials: the discovery report without the hidden table. | none |
| `HIDDEN-TABLE.researcher-only.json` | Only with reveal on at export: the report with each material's effect, and rules graded against it. Without reveal the manifest says "withheld". | none |

The call log is never copied. The "model calls" count comes from the run's own journal, not from the call guard's count.

## 7. Limits

- Saves are allowed only for runs driven by the journalled inputs. Runs that used the other six interventions cannot be saved.
- Restore time grows with run length; nothing is snapshotted.
- A save holds raw model reply text, which is replay-necessary call content.
- The conversation, decision and interaction records begin when the world is created or restored. After a restore they are rebuilt by the replay itself, because the host listens to the replayed run from tick 0.
- The record caps are ring buffers, so an export of a very long run loses its oldest entries, and the manifest counts them.
- **Test-only dialogs:** with `YGG_TEST_DIALOG_DIR=<folder>` set and an unpackaged lab, main answers the dialogs from that folder: `run.yggsave.json` for save and open, and the folder itself for export. A packaged build or an unset variable shows the real dialogs. Unit tests drive the handlers with fake dialogs, so the native dialogs themselves are exercised only by hand.
