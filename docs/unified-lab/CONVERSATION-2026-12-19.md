# Genuine communication — the conversation step (2026-12-19)

Section 3 of `DIRECTIVE-2026-12-19.md`. The beings talk through the hosted model, under a hard cap of 2,000 provider calls enforced in code. This note covers what was built, what the cap guarantees and where it stops, what sets off a think, what a being remembers of talk, what "told" means, and the limits.

## 1. The cap (lab main process)

**Where it sits.** `packages/lab/src/main/callGuard.ts`. `guardedBackend()` is the only place in the lab that constructs a `FireworksMindBackend`, and it always passes the guard's `fetchFor()` as the backend's `fetchImpl`. So every HTTP request to the provider, retries included, goes through `ModelCallGuard`. `main/index.ts` builds a guarded backend for each `llm:complete` and no longer imports `FireworksMindBackend` at all. A test (`test/callGuard.test.ts`, "the one door") scans the lab source and fails if any other file names `FireworksMindBackend` or if any other main file calls `fetch(`.

**Files** (in the lab home: `YGG_HOME`, else `~/.yggdrasil-lab`):
- `model-calls.json`: the counter, `{"used": n, "limit": 2000}`.
- `model-calls.jsonl`: one line per call made.
- `model-calls.lock`: held only while a count is taken.

**Guarantees.**
- The limit is `MODEL_CALL_LIMIT`, the engine's `HARD_CALL_CEILING` (2,000), a constant. The guard reads no environment variable. Its constructor takes only a directory and a clock. `llm:calls` takes no renderer argument. The only new renderer value on `llm:complete` is the run's seed, and it goes into the log line and nowhere else (`seedForLog`). A `limit` field written into the counter file is ignored.
- The count is written before the request leaves: lock, read, check, write a temp file, rename, unlock, and only then fetch.
- A missing counter file means 0 calls made.
- A counter that cannot be read or parsed (not JSON, negative, a fraction, not a number, a directory) refuses every call with `MODEL_CALL_COUNTER_UNREADABLE`. The file is left as found.
- At 2,000 every call is refused with `MODEL_CALL_CAP_REACHED`, and the provider is not called.
- A lock that stays held for 2 s (another lab mid-count, or one left behind by a crash) refuses the call with `MODEL_CALL_COUNTER_LOCKED`, and the message says the lock may be deleted if no other lab is running.
- A request that failed (HTTP error or network error) still counts, because it went out.

**Log line.** Each line holds:
- `n`, wall-clock `at`, `seed`, `beingId`, `tick`, `model`;
- `request`: the JSON body sent, with the full system and user prompt;
- `status` with the raw `reply`, or the `error`;
- `latencyMs`;
- `usage`: the provider's token counts, when the reply has them.

Request headers are never logged. As a second guard, the key's text is cut out of every line, in case a provider ever echoes it back.

**Limits, plainly.**
- Deleting `model-calls.json`, or starting the lab with a different `YGG_HOME`, starts a fresh count. The guard stops the lab overspending by itself. It does not stop someone editing its files.
- A crash between the count and the log line leaves the counter one ahead of the log. That error is in the safe direction.
- The count is per lab home, not per key or per provider account.
- Retries inside `FireworksMindBackend` do not exist (it makes one fetch). The engine's retry (`LlmMind`, two attempts) is a second `llm:complete`, so it is a second counted call.

**UI.** "model calls: N of 2,000 used" appears in the run's stats panel and in the key bar, which is shown while no key is saved. The Voxel tab's Minds section shows it too. It is read over IPC (`llm:calls` → preload `modelCalls()`), and the client reads it again after every think call settles. A refused or failed call shows as "last refused call (for #id): MODEL_CALL_CAP_REACHED: …", with what the being did instead.

## 2. Choosing which beings use the model

- The Voxel tab has a "Minds" list: one control per living being, "mind: built-in policy / language model". Everyone starts on built-in.
- Choosing the language model sends `{kind:'mind'}` to the worker, which calls `Experiment.makeConscious`, a ledgered intervention.
- The engine has no way to undo it, so the control locks and the text says the choice holds until a new world.
- The control is disabled, with the reason shown, when:
  - no key is saved;
  - the run was built without a model;
  - the counter cannot be read;
  - all 2,000 calls are used.
- The text gives each being's think interval in run ticks, `round(180 − curiosity × 1.1)`, 70–180, from the engine's own minds. It also gives calls per minute at the current speed, using the lab clock (2400/7200 ticks per second at 1×), and it says retries and replies add to that.

## 3. Replies in time (`Runtime`, behind `ExperimentOptions.conversation`)

- When a model-driven being has heard words from someone else since its last model think, it thinks at the next tick (trigger `conversation`) instead of waiting out its interval.
- `REPLY_MIN_GAP_TICKS = 30`: there are at least 30 ticks between two hearing-set-off thinks of one being.
- There is never more than one call pending per being (`CognitionScheduler`, and the check runs before anything is built).

**While a call is out**, the being keeps acting on the built-in policy: it walks, eats, sleeps, and can say a canned line. When the reply lands, its plan replaces what the being was doing, even if things have moved on.

**At high speed**, a call takes real seconds. At 2400× (about 800 ticks/s), a 2-second call spans about 1,600 ticks, which is longer than any think interval. So a model-driven being is then mostly run by the built-in policy, and its answers arrive late. The Minds text says this, with the number for the current speed.

**A refused or failed call** is tried once more; then the being takes its built-in plan and tries again at its next think.

**Reflex runs.** Runs with no conscious being do not touch this path. The four baseline fingerprints are unchanged, and a 12-being reflex run fingerprints the same with the option on and off.

## 4. What a being remembers of talk

- **The speaker remembers its own utterance.** The memory has origin experience, no `toldBy`, and the words and the target as subjects. This was confirmed in `memoryFromEvent`.
- **Hearers remember what they heard**: `toldBy` is the speaker, and the memory records whether the words were addressed to them.

**The prompt section** "CONVERSATIONS WITH THOSE AROUND YOU NOW" is built from the being's own memory, regardless of age:
- for each being or person it perceives now, both sides' words with the day, oldest first;
- `CONVERSATION_PARTNERS_MAX = 4` partners (most recently talked-with first);
- `CONVERSATION_LINES_MAX = 6` lines each (the newest).

It says the words are what was said, not something the being knows.

**Its own words said to no one in particular.** The being's own utterances that had no `targetId` are not attributed to any partner, so they never appear in a conversation. They come back in a separate section after the conversations, "WHAT YOU SAID TO EVERYONE NEAR (newest first)":
- one line per utterance, with the day and the JSON-quoted words;
- read from the being's own memory, whatever their age;
- at most `SAID_TO_ALL_MAX = 4`;
- never in `told()` or the knowledge store.

The section is absent when the being has said nothing untargeted, so the prompt of a being that never spoke is unchanged. The think input field is `saidToAll`. Main's IPC guard validates its shape and bound like the other fields, and main rebuilds the same prompt from it.

## 5. What "told" means

`AgentMind.told()` lists every free-text thing the being was told and still remembers: text, who said it, when, and whether it was addressed to the being. It is read from memory on each call. It is not a store, and nothing from it is written to knowledge.

In the prompt, "OTHER THINGS YOU WERE TOLD" lists up to `TOLD_PROMPT_LIMIT = 6` told things that are not already shown under heard words or conversations, newest first. The header says they are unchecked and may be untrue.

A structured `share-knowledge` utterance still goes through `intakeTestimony`, as before. Its words also appear in `told()`, because the being was told them.

**Where it shows.** The Inspector (World tab) and "What it holds" (Voxel tab) show three separate lists:
- "Knows first-hand": held knowledge whose origin is not testimony;
- "Holds from testimony": beliefs from structured tellings, with who told it;
- "Was told in words": `told()`, marked unverified.

The person's own words are shown as theirs, not as a being's.

**Addressing.** In the Voxel tab the person can say something to everyone in earshot, or to one being that can see their body. Choosing a being sets `targetId`.

## 6. Nothing scripted

- No canned reply was added anywhere.
- The built-in policy's existing lines (five greetings, templated `share-knowledge`) are unchanged, because the fingerprints depend on them. Every one of them is labelled in the feed and the Voxel transcript as "built-in policy line, not a model's".
- A line is marked "written by its language model" only when it matches, as it is spoken, an utterance in one of that being's model replies that parsed. Each match is used up, so a later built-in line with the same words is not taken for the model's.
- Tests use scripted backends, each named as a test double.

## 7. Limits and gaps

- `conversation` is an `ExperimentOptions` flag (the lab turns it on). It is not in `RunFlags` or the run manifest, so a recorded run does not say it was on.
- The real provider path has never run: no call was made in this step. The owner's first real call exercises, for the first time:
  - the guard around a real `fetch` and a real response body;
  - the real Fireworks reply shape and its `usage` field;
  - Electron's wording of a rejected IPC call, seen by a real renderer;
  - latency at speed.

  The main-side prompt rebuild for an input that carries `conversations` / `saidToAll` / `toldUnchecked` is covered by a test with a fake provider.
- A reply that arrives after the being has died or the world was replaced is dropped, as before.
- The "Say to" list offers only beings that can see the person's body now.
