# Inspecting a being: goals, plan, why, interactions, memories (2026-12-19)

Milestone 6, `DIRECTIVE-2026-12-19.md` §5, its first three lines (inspect memories, beliefs and goals; see why a Gahallian chose an action; record successful and failed physical interactions). Uncommitted, for review.

## Engine: decisions, as they are made

- **Hook:** `Experiment.onDecision(listener)` (→ `SimRuntime.onDecision`) returns an unsubscribe. Types in `packages/engine/src/runner/decisions.ts`.
  - With no listener the runtime builds nothing (each call site checks `decisionListeners.size > 0` first).
  - Observation only: nothing in the run reads a record.
- **When a record is made:** each time a plan is handed to a body.
  - `policy`: in `SimRuntime.advance`, where the built-in policy plans because the body's plan is done. The trigger is always `planCompleted`: that is what the engine passes there, also when the previous plan ended in a refusal.
  - `model`: in the scheduler callback, when a model's reply lands and its plan is applied. `tick` is the landing tick (`exp.tick` then); `model.askedAtTick` is when it was handed off. The trigger is `periodic` or `conversation`.
  - `policy-after-model-failure`: the same place, when that think's cognition record (`CognitionLog.latestFor(being)`, asked at the same tick) says `fellBackToReflex`. `model.failure` is that record's `error` text: the parse error for an unreadable reply, the transport error for a refused or failed call.
  - `person`: in `SimRuntime.applyPersonPlan`, when the gate let the act through (non-empty plan). A refused command makes no record.
- **What a record holds:** tick, being id, decider, trigger, `policyBranch`, the body's needs at that moment, the mind's goals after the decision (id, description, need), the plan as handed (copies of the steps, Speak steps included), and for a model: the thought it wrote and the utterances of its reply as spoken.
  - A fallback record has no thought, no utterances and no branch label (see "Not recorded").
  - A person's record has no goals and no trigger (no mind).
- **Built-in policy branch labels:** `ReflexMind.lastBranch` (`worlds/forager/reflexPolicy.ts`) is set at each branch of `think` that ends in a plan, from the fixed list `REFLEX_BRANCHES` (18 labels):
  - hunger: eat food it carries / go to food it sees and gather / go to a remembered place it gathered food / wander to look for food
  - rest: go to a shelter it sees and sleep / sleep where it is (no shelter in sight)
  - safety: flee from a being it fears / go to a shelter it sees and wait / build a shelter (carries 3+ wood) / go to a tree it sees and gather wood / wander (no shelter, wood or tree in sight)
  - company: go to another being and pass on a belief / go to another being and greet it / wander (no one in sight)
  - nothing pressing: practise a craft it knows / go to the place of a story it was told / stay near a being it likes / explore
  - Read through `AgentMind.policyBranch` and the optional `ReflexPolicy.lastBranch`. A policy that keeps no label (e.g. `WaitingMind`) gives null.
  - "In sight" means what the policy was handed (the being's perception), not what the map shows.
- **Unchanged run:** the four baseline fingerprints are identical, and a 100-being three-day run pinned on the code before this step (`8c9435c758c8156d:2524857`) is identical with a listener attached (`test/decisions.test.ts`).

## Lab worker: what it keeps (`packages/lab/src/renderer/sim/inspection.ts`)

- **Interaction record** (`InteractionRecord`), filled from `exp.bus` for the whole run:
  - Entries: tick, day, who (body id), act, event, what (`objectKind`, `nodeKind`, `buildKind` or `made`), first target, x/y (the event's own place), ok, reason.
  - Succeeded acts: `GatherSucceeded` (Gather, or Dig when `dug`), `DugGround`, `PlacedBlock`, `AteFood`, `DrankWater`, `BuiltStructure`, `Crafted`, `DepositedItem`/`SeedDeposited`, `WithdrewItem`, `GaveItem`, `AttackedAgent`.
  - Failed acts: `IntentRejected` (act = `intentKind`, reason = the engine's `reason`) and `GatherFailed` (no reason field; the engine emits it only when the node had nothing left; the panel shows the event name).
  - Cap: `INTERACTION_RECORD_CAP` = 200,000 entries. Past it, each new entry replaces the oldest and `dropped` counts it; the panel says so. The per-body counts by act are never capped.
- **Decision book** (`DecisionBook`): each body's latest `DECISIONS_KEPT_PER_BEING` = 20 records and its total, from `exp.onDecision`, subscribed at world creation.
- **Query** `inspect {id, memoryOffset}` (protocol v8), answered in the worker, never streamed:
  - goals (`AgentMind.goals`; null for the person's body), the plan the body holds now (`plan`, `planStep`, `planDone`), the decision book's entry, interaction counts and the newest `INTERACTIONS_SHOWN` = 30 entries, record size/cap/dropped.
  - Memories: one page of `MEMORY_PAGE` = 25 from `mind.memory.all()` newest first (by formation order), from `memoryOffset`: id, tick, type, origin, `toldBy` (marked when the speaker was the person's body), object kind, importance (shown as salience), heard words. Plus how many are held, how many were ever formed (`totalCount`) and the stream's capacity.

## The inspector (`packages/lab/src/renderer/InspectionView.tsx`)

- Shown in the World tab's Inspector (above the three belief lists, which are unchanged) and in the Voxel tab (Minds → "What it holds", and "Inspect your body" for the person). It asks the run once a second while open.
- Sections: current goals; current plan with the step it is on; "Why this plan" = the latest decision record as recorded (who decided, trigger, the policy's branch label or "the policy does not record why", the model's thought and words, or why its reply was not used; the needs, goals and plan at that moment); up to 8 earlier decisions; interaction counts and recent entries with reasons; memories with Newer / Older.
- When the plan the body holds differs from the plan last handed to it, the panel says so. The one rule in the run that changes a held plan is the body's own critical-hunger Eat insert (`YggdrasilSystem.urgentOverride`).
- The person's body: decisions are its accepted commands; the panel says it has no mind, so no goals and no memories (rather than empty lists). Its belief lists are not shown.

## Not recorded / limits

- A fallback plan carries no branch label: the shared fallback policy inside `LlmMind` is not read, because another being's think can run it before the reply lands.
- The policy's own reasons go no further than its branch. Which node, shelter or being it picked within a branch is visible only in the plan.
- Decisions before the lab subscribed are not recorded; the worker subscribes at world creation, so in the lab that is none.
- If a model think's cognition record were missing (the log keeps 2,000), the record would say `model` with no failure. One think per being is in flight at a time, so this should not happen.
- Memories page by an offset from the newest, re-read every second: while the run runs, new memories push the page along.
- A dead being's memories were released by the engine at death; the panel says so. Its goals, decisions and interactions stay.
- Consequences are not interactions: `BecameSick`, `NodeExhausted`, predator encounters, deaths. Speech is not either (it has its own transcript); a refused Speak is left out.
- The decision book keeps records for every body that ever lived, 20 each, for the whole run.
