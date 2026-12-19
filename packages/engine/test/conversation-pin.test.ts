import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Experiment } from '../src/index.js';
import type { ExperimentOptions, IMindBackend, ThinkInput, ThinkPrompt } from '../src/index.js';

/**
 * A MODEL-DRIVEN BEING THAT HEARD NOTHING AND SAID NOTHING IS PROMPTED
 * EXACTLY AS BEFORE. The expected hash below was produced by running this file
 * against the unmodified engine at `9c50b0f`, before conversation memory and
 * reply-on-hearing existed. The prompt is captured where it really leaves the
 * run — handed to the backend — so every step the runtime adds is covered.
 */

const EXPECTED_PROMPT_SHA256 = '3b707053663ab6eafd4e8ee670e315a9ca907eda04d34d5a7b9d1f3b7e2ac394';

/** A TEST DOUBLE, not a model: it keeps the prompts it is handed and answers with an empty decision. */
class RecordingDouble implements IMindBackend {
  readonly modelId = 'test/recording-double';
  readonly prompts: { id: number; tick: number; text: string }[] = [];
  complete(prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    this.prompts.push({ id: input.snapshot.id, tick: input.worldView.tick, text: `${prompt.system}\n---\n${prompt.user}` });
    return Promise.resolve(JSON.stringify({ goals: [], plan: [], utterances: [] }));
  }
}

async function firstPrompt(extra: Partial<ExperimentOptions>): Promise<string> {
  const double = new RecordingDouble();
  const exp = new Experiment({ seed: 'conversation-pin', agentCount: 2, mindBackend: double, now: () => 0, ...extra });
  const [a, b] = exp.agentIds as [number, number];
  exp.makeConscious(a);
  let spoke = false;
  exp.bus.on((e) => {
    if (e.type === 'UtteranceSpoken' && e.actorId === a) spoke = true;
  });
  const o = exp.geography.origin;
  for (let chunk = 0; chunk < 40 && !double.prompts.some((p) => p.id === a); chunk++) {
    exp.provisionNeeds([a, b], { hunger: 0, rest: 0, safety: 0, socialConnection: 0, health: 100, clearSickness: true });
    exp.relocate(a, o.x, o.y);
    exp.relocate(b, o.x + 400, o.y);
    exp.advance(10);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  await exp.settleCognition();
  const first = double.prompts.find((p) => p.id === a);
  expect(first).toBeDefined();
  expect(first!.text).not.toContain('WORDS YOU HEARD');
  // A being that never spoke: nothing of its own words can be in the prompt.
  expect(spoke).toBe(false);
  expect(first!.text).not.toContain('WHAT YOU SAID TO EVERYONE NEAR');
  return first!.text;
}

describe('the prompt of a model-driven being with no talk is the prompt it was before', () => {
  it('same bytes as the unmodified engine (options as before)', async () => {
    const sha = createHash('sha256').update(await firstPrompt({})).digest('hex');
    if (process.env['YGG_PRINT_CONVERSATION_PIN']) console.log(JSON.stringify({ sha }));
    expect(sha).toBe(EXPECTED_PROMPT_SHA256);
  });

  it('same bytes with `conversation` on, when there was no talk', async () => {
    const sha = createHash('sha256').update(await firstPrompt({ conversation: true })).digest('hex');
    expect(sha).toBe(EXPECTED_PROMPT_SHA256);
  });
});
