import { describe, expect, it, vi } from 'vitest';
import { Experiment, REFLEX_BRANCHES } from '../src/index.js';
import type { DecisionRecord, IMindBackend, ThinkInput, ThinkPrompt } from '../src/index.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * DECISIONS, AS THEY ARE MADE (`Experiment.onDecision`): one record each time a
 * plan is handed to a body, holding only what was there at that moment.
 *
 * The "models" below are TEST DOUBLES defined in this file: fixed text, not a
 * language model. They only prove where a reply's thought and words land in
 * the record and what the record says when a reply is not used.
 */

vi.setConfig({ testTimeout: 300_000 });

/** TEST DOUBLE: answers every think with the same fixed reply, and keeps the tick each think was asked at. */
class FixedReplyDouble implements IMindBackend {
  readonly modelId = 'test/fixed-reply';
  readonly askedAt: number[] = [];

  constructor(private readonly reply: () => string) {}

  async complete(_prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    this.askedAt.push(input.worldView.tick);
    return this.reply();
  }
}

function collect(exp: Experiment): DecisionRecord[] {
  const seen: DecisionRecord[] = [];
  exp.onDecision((r) => seen.push(r));
  return seen;
}

/** Advance one tick at a time, letting thinks land in between, until `done` or `limit` ticks. */
async function runUntil(exp: Experiment, done: () => boolean, limit: number): Promise<void> {
  for (let i = 0; i < limit && !done(); i++) {
    exp.advance(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** A dry point with dry ground for `room` units in every direction (scanned outward from the plane's middle). */
function dryPoint(exp: Experiment, room = 40): { x: number; y: number } {
  const g = exp.geography;
  for (let r = 0; r < g.span / 2; r += 5) {
    for (let a = 0; a < 16; a++) {
      const x = g.origin.x + r * Math.cos((a / 16) * Math.PI * 2);
      const y = g.origin.y + r * Math.sin((a / 16) * Math.PI * 2);
      let dry = true;
      for (let dx = -room; dx <= room && dry; dx += 2) {
        for (let dy = -room; dy <= room && dry; dy += 2) if (g.isDeepWater(x + dx, y + dy)) dry = false;
      }
      if (dry && x - room > g.edge && y - room > g.edge && x + room < g.span - g.edge && y + room < g.span - g.edge) return { x, y };
    }
  }
  throw new Error('no dry ground');
}

describe('decision records', () => {
  it('a built-in-policy plan: one record whose plan and needs are the body’s at that moment', () => {
    const exp = new Experiment({ seed: 'decisions-reflex', agentCount: 6 });
    const atRecord: { plan: string; needs: string }[] = [];
    const seen: DecisionRecord[] = [];
    exp.onDecision((r) => {
      const body = exp.agentBody(r.beingId)!;
      atRecord.push({ plan: JSON.stringify(body.plan), needs: JSON.stringify(body.needs) });
      seen.push(r);
    });
    exp.advance(1); // every body starts with its plan done, so every being plans on tick 0
    expect(seen.map((r) => r.beingId).sort((a, b) => a - b)).toEqual([...exp.agentIds].sort((a, b) => a - b));
    seen.forEach((r, i) => {
      expect(r).toMatchObject({ tick: 0, decider: 'policy', trigger: 'planCompleted', model: null });
      expect(JSON.stringify(r.plan)).toBe(atRecord[i]!.plan);
      expect(JSON.stringify(r.needs)).toBe(atRecord[i]!.needs);
      expect(r.plan).toEqual(exp.agentBody(r.beingId)!.plan); // still what it holds at the end of the tick
      expect(REFLEX_BRANCHES as readonly string[]).toContain(r.policyBranch);
      expect(r.goals).toEqual(exp.minds.get(r.beingId)!.goals.map((g) => ({ id: g.id, description: g.description, need: g.need ?? null })));
    });
    // A copy, not the body's own array: the body may change its plan later, the record may not.
    expect(seen[0]!.plan).not.toBe(exp.agentBody(seen[0]!.beingId)!.plan);
  });

  it('a model-driven being: the record carries its thought and words, at the tick the reply landed', async () => {
    const reply = JSON.stringify({
      goals: [],
      plan: [],
      utterances: [{ speechAct: 'inform', text: 'Is anyone near?' }],
      thought: 'TEST DOUBLE: a fixed thought',
    });
    const backend = new FixedReplyDouble(() => reply);
    const exp = new Experiment({ seed: 'decisions-model', agentCount: 3, mindBackend: backend, now: () => 0 });
    const [id] = exp.agentIds as [number];
    expect(exp.makeConscious(id)).toBe(true);
    const seen = collect(exp);
    const fromModel = (): DecisionRecord[] => seen.filter((r) => r.beingId === id && r.decider !== 'policy');
    let tickWhenLanded = -1;
    exp.onDecision((r) => {
      if (r.beingId === id && r.decider === 'model' && tickWhenLanded < 0) tickWhenLanded = exp.tick;
    });
    await runUntil(exp, () => fromModel().length > 0, 2000);
    const r = fromModel()[0]!;
    expect(r.decider).toBe('model');
    expect(r.tick).toBe(tickWhenLanded);
    expect(r.trigger).toBe('periodic');
    expect(r.policyBranch).toBeNull();
    expect(r.model).toEqual({
      askedAtTick: backend.askedAt[0],
      thought: 'TEST DOUBLE: a fixed thought',
      utterances: [{ speechAct: 'inform', targetId: null, text: 'Is anyone near?' }],
      failure: null,
    });
    expect(r.plan.map((s) => s.kind)).toEqual(['Speak']);
    expect(r.plan[0]!.utterance).toMatchObject({ speechAct: 'inform', text: 'Is anyone near?' });
  });

  it('an unreadable reply and a refused call: the record says the built-in plan was used, and why', async () => {
    for (const failing of [
      { reply: () => 'this is not a decision', expect: /./ },
      {
        reply: () => {
          throw new Error('TEST DOUBLE: refused');
        },
        expect: /TEST DOUBLE: refused/,
      },
    ]) {
      const backend = new FixedReplyDouble(failing.reply);
      const exp = new Experiment({ seed: 'decisions-fallback', agentCount: 3, mindBackend: backend, now: () => 0 });
      const [id] = exp.agentIds as [number];
      exp.makeConscious(id);
      const seen = collect(exp);
      const fromModel = (): DecisionRecord[] => seen.filter((r) => r.beingId === id && r.decider !== 'policy');
      await runUntil(exp, () => fromModel().length > 0, 2000);
      const r = fromModel()[0]!;
      expect(r.decider).toBe('policy-after-model-failure');
      expect(r.model).toMatchObject({ askedAtTick: backend.askedAt[0], thought: null, utterances: [] });
      expect(r.model!.failure).toMatch(failing.expect);
      expect(r.model!.failure).toBe(exp.cognitionLog!.latestFor(id)!.error);
      expect(r.plan.length).toBeGreaterThan(0);
    }
  });

  it('a person’s accepted command is the person’s; a refused one makes no record', () => {
    const exp = new Experiment({ seed: 'decisions-person', agentCount: 2 });
    const p = dryPoint(exp);
    const pid = exp.embodyPerson(p)!;
    const seen = collect(exp);
    expect(exp.commandPerson(pid, { kind: 'MoveTo', x: p.x + 5, y: p.y })).toEqual({ accepted: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      tick: exp.tick,
      beingId: pid,
      decider: 'person',
      trigger: null,
      policyBranch: null,
      needs: { ...exp.agentBody(pid)!.needs },
      goals: [],
      plan: [{ kind: 'MoveTo', x: p.x + 5, y: p.y }],
      model: null,
    });
    expect(exp.commandPerson(pid, { kind: 'NoSuchAct' }).accepted).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('a listener changes nothing: the fingerprint is the same with one and without', () => {
    const plain = new Experiment({ seed: 'decisions-fp', agentCount: 30 });
    plain.advance(2400);
    const watched = new Experiment({ seed: 'decisions-fp', agentCount: 30 });
    const seen = collect(watched);
    watched.advance(2400);
    expect(seen.length).toBeGreaterThan(0);
    expect(fingerprintOf(watched)).toBe(fingerprintOf(plain));
  });

  it('every built-in plan over a 100-being, three-day run carries a label from the fixed list; the run is unchanged', () => {
    const exp = new Experiment({ seed: 'inspect-branches', agentCount: 100 });
    const seen = collect(exp);
    exp.advance(2400 * 3);
    const policy = seen.filter((r) => r.decider === 'policy');
    expect(policy.length).toBeGreaterThan(1000);
    for (const r of policy) expect(REFLEX_BRANCHES as readonly string[]).toContain(r.policyBranch);
    // Taken on the code before the labels and the hook existed (2026-12-19, HEAD 81f684a).
    expect(fingerprintOf(exp)).toBe('8c9435c758c8156d:2524857');
  });
});
