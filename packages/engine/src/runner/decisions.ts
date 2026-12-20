import type { ThinkTrigger } from '../contract/types.js';
import type { WireIntent } from '../contract/wire.js';

/**
 * DECISIONS, AS THEY ARE MADE — an observational hook on the runtime.
 *
 * One record each time a plan is handed to a body (`SimRuntime.onDecision`).
 * It holds only what was there at that moment; nothing is inferred and nothing
 * is read back into the run. With no listener the runtime builds nothing.
 *
 * Who decided:
 *  - `policy`: the world's built-in policy planned because the body's plan was done.
 *  - `model`: a language model's reply landed and its plan was handed over.
 *  - `policy-after-model-failure`: a model was asked, its reply was refused or
 *    unreadable, and the built-in policy's plan was handed over instead.
 *  - `person`: a person's command was accepted for their body.
 */
export type Decider = 'policy' | 'model' | 'policy-after-model-failure' | 'person';

/** A goal as the mind holds it. */
export interface DecisionGoal {
  id: number;
  description: string;
  need: string | null;
}

/** One utterance in a model's decision, as it was spoken. */
export interface DecisionUtterance {
  speechAct: string;
  targetId: number | null;
  text: string | null;
}

/** What a model's think carried, for `model` and `policy-after-model-failure`. */
export interface ModelDecision {
  /** Tick the think was handed to the model (the record's `tick` is when it landed). */
  askedAtTick: number;
  /** The thought text the model wrote; null when it wrote none or its reply was not used. */
  thought: string | null;
  /** The utterances in its reply as spoken; empty when its reply was not used. */
  utterances: DecisionUtterance[];
  /** Why the reply was not used: the engine's own error text for that think (`CognitionRecord.error`); null when it was used. */
  failure: string | null;
}

export interface DecisionRecord {
  tick: number;
  beingId: number;
  decider: Decider;
  /** The trigger the engine passed to the think; null for a person's command. */
  trigger: ThinkTrigger | null;
  /** The built-in policy's own label for the branch that chose the plan, when the policy reports one; null otherwise. */
  policyBranch: string | null;
  /** The body's needs at that tick. */
  needs: Record<string, number>;
  /** The mind's goals after the decision; empty for a person (no mind). */
  goals: DecisionGoal[];
  /** The plan as handed to the body (copies of its steps), utterance steps included. */
  plan: WireIntent[];
  model: ModelDecision | null;
}

export type DecisionListener = (record: DecisionRecord) => void;
