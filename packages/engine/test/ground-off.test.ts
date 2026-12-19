import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Experiment, buildThinkPrompt, foragerAdapter } from '../src/index.js';
import { enrichCulture } from '../src/runner/promptCulture.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * SHARED GROUND OFF CHANGES NOTHING. The expected values below were produced by
 * running exactly this file against the unmodified engine at `e6944e0`, before
 * the ground layer existed. A run without `sharedGround` — a person who digs
 * where it stands, asks for an act this world does not have, and a conscious
 * being's prompt in a fixed situation — must give the same bytes today.
 */

const EXPECTED_FINGERPRINT = 'e24259c929a3e619:171393';
const EXPECTED_PROMPT_SHA256 = 'fe0fff00a6860adbf17e5501c6bda6d56d54174fcddb7164bc208305630948b6';

function drive(): Experiment {
  const exp = new Experiment({ seed: 'ground-off', agentCount: 6 });
  exp.advance(150);
  const first = exp.agentIds[0]!;
  const at = exp.agentEntity(first)!.components['Transform2D'] as { x: number; y: number };
  const id = exp.embodyPerson({ x: at.x + 3, y: at.y })!;
  exp.grantItems(id, { stone: 2 });
  exp.commandPerson(id, { kind: 'Dig' });
  exp.advance(2);
  exp.commandPerson(id, { kind: 'Dig', x: at.x + 4, y: at.y });
  exp.advance(2);
  exp.commandPerson(id, { kind: 'Place', x: at.x + 4, y: at.y, objectKind: 'stone' });
  exp.advance(2);
  exp.advance(900);
  return exp;
}

function promptOf(exp: Experiment): string {
  const id = exp.agentIds[1]!;
  exp.makeConscious(id);
  const mind = exp.minds.get(id)!;
  const entity = exp.agentEntity(id)!;
  const snapshot = exp.perception.snapshotFor(exp.world, entity, exp.tick);
  const view = exp.perception.worldViewFor(exp.world, entity, exp.tick);
  // The runtime is the culture host; reached through the facade's private field on purpose (a test device).
  const rt = (exp as unknown as { rt: Parameters<typeof enrichCulture>[0] }).rt;
  const input = enrichCulture(rt, mind.buildThinkInput(snapshot, view, 'periodic'), id, mind, true);
  const prompt = buildThinkPrompt(input, foragerAdapter);
  return `${prompt.system}\n---\n${prompt.user}`;
}

describe('a run without shared ground is the run it was before the ground existed', () => {
  it('(g) same fingerprint and same conscious-mind prompt as the unmodified engine', () => {
    const exp = drive();
    const fingerprint = fingerprintOf(exp);
    const sha = createHash('sha256').update(promptOf(exp)).digest('hex');
    if (process.env['YGG_PRINT_GROUND_OFF']) console.log(JSON.stringify({ fingerprint, sha }));
    expect(fingerprint).toBe(EXPECTED_FINGERPRINT);
    expect(sha).toBe(EXPECTED_PROMPT_SHA256);
  });
});
