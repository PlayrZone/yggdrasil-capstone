import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Experiment, buildThinkPrompt, foragerGroundAdapter } from '../src/index.js';
import { enrichCulture } from '../src/runner/promptCulture.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * UNKNOWN MATERIALS OFF CHANGES NOTHING. The expected values below were produced
 * by running exactly this file against the unmodified engine at `7444c16`,
 * before unknown materials existed. A run the way the lab makes it (shared
 * ground, ground movement, conversation) with a person who gathers and eats,
 * and a conscious being's prompt in a fixed situation, must give the same bytes.
 */

const EXPECTED_FINGERPRINT = '68f0942cbb518b5c:177314';
const EXPECTED_PROMPT_SHA256 = 'cdf4862563da6029f54c7c8226575e78e4a2280926d00b7c47faaca60d048db7';

function drive(): Experiment {
  const exp = new Experiment({ seed: 'unknown-off', agentCount: 8, sharedGround: true, groundMovement: true, conversation: true });
  exp.advance(150);
  const bush = exp.resourceNodes().find((n) => n.kind === 'berryBush')!;
  const id = exp.embodyPerson({ x: bush.x + 0.5, y: bush.y })!;
  exp.commandPerson(id, { kind: 'Gather', targetId: bush.id });
  exp.advance(2);
  exp.commandPerson(id, { kind: 'Eat', objectKind: 'berry' });
  exp.advance(2);
  exp.grantItems(id, { mushroomRed: 1 });
  exp.commandPerson(id, { kind: 'Eat', objectKind: 'mushroomRed' });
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
  const rt = (exp as unknown as { rt: Parameters<typeof enrichCulture>[0] }).rt;
  const input = enrichCulture(rt, mind.buildThinkInput(snapshot, view, 'periodic'), id, mind, true);
  const prompt = buildThinkPrompt(input, foragerGroundAdapter);
  return `${prompt.system}\n---\n${prompt.user}`;
}

describe('a run without unknown materials is the run it was before they existed', () => {
  it('(g) same fingerprint and same conscious-mind prompt as the unmodified engine', () => {
    const exp = drive();
    const fingerprint = fingerprintOf(exp);
    const sha = createHash('sha256').update(promptOf(exp)).digest('hex');
    if (process.env['YGG_PRINT_UNKNOWN_OFF']) console.log(JSON.stringify({ fingerprint, sha }));
    expect(fingerprint).toBe(EXPECTED_FINGERPRINT);
    expect(sha).toBe(EXPECTED_PROMPT_SHA256);
  });
});
