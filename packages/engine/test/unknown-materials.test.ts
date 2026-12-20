import { describe, expect, it } from 'vitest';
import {
  Experiment,
  UNKNOWN_SEED_PATTERN,
  UnknownMaterials,
  buildThinkPrompt,
  foragerAdapter,
  foragerGroundAdapter,
  foragerGroundEdges,
  parseUnknownWorldId,
  unknownMaterialsEdges,
} from '../src/index.js';
import type { ExperimentOptions, GahallianBody, ObjectKind, SimEvent, WorldAdapter } from '../src/index.js';
import type { Intent } from '../src/body/contract.js';
import { UNKNOWN_EFFECTS, takenWords } from '../src/worlds/forager/unknownMaterials.js';
import type { UnknownMaterial } from '../src/worlds/forager/unknownMaterials.js';
import { encodeThinkInputPlaces } from '../src/contract/wire.js';
import { enrichCulture } from '../src/runner/promptCulture.js';
import { classifyRuleTruth } from '../src/analysis/groundTruth.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * UNKNOWN MATERIALS (docs/unified-lab/UNKNOWN-MATERIALS-2026-12-19.md). These
 * tests check the FOUNDATION: that the names and the hidden table are what the
 * option's seed says, that the table reaches the body and the researcher's report
 * and nothing a mind is shown, and what the existing learners form when a body is
 * MADE to eat. Nothing here is a being discovering anything: in (d) the plan is
 * handed straight to a body by the test (`scriptedHands`, a test double), not
 * chosen by any mind.
 */

const OPTIONS: ExperimentOptions = {
  seed: 'um-run',
  agentCount: 6,
  sharedGround: true,
  groundMovement: true,
  conversation: true,
  unknownMaterials: { seed: 'um-a' },
};

function rtOf(exp: Experiment): { adapter: WorldAdapter } & Parameters<typeof enrichCulture>[0] {
  // The runtime, reached through the facade's private field on purpose (a test device).
  return (exp as unknown as { rt: { adapter: WorldAdapter } & Parameters<typeof enrichCulture>[0] }).rt;
}

function table(exp: Experiment): UnknownMaterial[] {
  return exp.discoveryReport()!.materials.map((m) => ({ name: m.name, source: m.source, effect: m.effect }));
}

function bodyOf(exp: Experiment, id: number): GahallianBody {
  return exp.agentBody(id)!;
}

function nodeOf(exp: Experiment, m: UnknownMaterial): { id: number; x: number; y: number } {
  return exp.resourceNodes().find((n) => n.kind === m.source)!;
}

/** Collect events while `fn` runs. */
function eventsDuring(exp: Experiment, fn: () => void): SimEvent[] {
  const seen: SimEvent[] = [];
  const off = exp.bus.on((e) => seen.push(e));
  fn();
  off();
  return seen;
}

describe('(a) names and the hidden table are a pure function of the option seed', () => {
  it('same seed, same materials; another seed, other names and another assignment of effects', () => {
    const a1 = new UnknownMaterials('um-a', foragerGroundAdapter);
    const a2 = new UnknownMaterials('um-a', foragerGroundAdapter);
    const b = new UnknownMaterials('um-b', foragerGroundAdapter);
    expect(a2.materials).toEqual(a1.materials);
    expect(b.materials.map((m) => m.name)).not.toEqual(a1.materials.map((m) => m.name));
    // Material i of one seed and material i of the other are given different effects somewhere.
    expect(b.materials.map((m) => m.effect)).not.toEqual(a1.materials.map((m) => m.effect));
    // The run's table is the same object the class computes.
    expect(table(new Experiment(OPTIONS))).toEqual(a1.materials);
  });

  it('every seed gets the fixed multiset of effects, and the seed moves each effect between positions', () => {
    const sorted = (effects: readonly { hungerRelief: number; sickTicks: number }[]): string[] =>
      effects.map((e) => `${e.hungerRelief}/${e.sickTicks}`).sort();
    const seenAt: Set<string>[] = UNKNOWN_EFFECTS.map(() => new Set());
    for (let i = 0; i < 40; i++) {
      const u = new UnknownMaterials(`seed-${i}`, foragerGroundAdapter);
      expect(sorted(u.materials.map((m) => m.effect))).toEqual(sorted(UNKNOWN_EFFECTS));
      u.materials.forEach((m, j) => seenAt[j]!.add(`${m.effect.hungerRelief}/${m.effect.sickTicks}`));
    }
    // Over 40 seeds every position held every one of the five distinct effects.
    for (const s of seenAt) expect(s.size).toBe(5);
  });

  it('names are three consonant-vowel syllables and collide with no word of either forager world', () => {
    const taken = new Set([...takenWords(foragerAdapter), ...takenWords(foragerGroundAdapter)]);
    for (let i = 0; i < 40; i++) {
      const u = new UnknownMaterials(`seed-${i}`, foragerGroundAdapter);
      expect(new Set(u.materials.map((m) => m.name)).size).toBe(6);
      for (const m of u.materials) {
        expect(m.name).toMatch(/^([bdfgklmnprstvz][aeiou]){3}$/);
        expect(taken.has(m.name)).toBe(false);
        expect(taken.has(m.source.toLowerCase())).toBe(false);
        expect(m.source).toBe(`${m.name}Source`);
      }
    }
  });

  it('a seed outside the pattern is refused; the adapter id carries the seed and parses back', () => {
    expect(() => new UnknownMaterials('has space', foragerGroundAdapter)).toThrow();
    expect(() => new UnknownMaterials('x'.repeat(33), foragerGroundAdapter)).toThrow();
    expect(UNKNOWN_SEED_PATTERN.test('um-a')).toBe(true);
    const edges = unknownMaterialsEdges(foragerGroundEdges, 'um-a');
    expect(edges.adapter.id).toBe('forager-continent-ground+unknown:um-a');
    expect(parseUnknownWorldId(edges.adapter.id)).toEqual({ baseId: 'forager-continent-ground', seed: 'um-a' });
    expect(parseUnknownWorldId('forager-continent-ground+unknown:bad seed')).toBeNull();
    expect(parseUnknownWorldId('forager-continent-ground')).toBeNull();
    expect(rtOf(new Experiment(OPTIONS)).adapter.id).toBe(edges.adapter.id);
    expect(() => new Experiment({ ...OPTIONS, scenario: 'forager-continent' })).toThrow();
  });

  it('every material stands as 21 nodes (3 in each of the seven dry regions)', () => {
    const exp = new Experiment(OPTIONS);
    expect(exp.discoveryReport()!.materials.map((m) => m.nodes)).toEqual([21, 21, 21, 21, 21, 21]);
  });
});

/** The words a leak would be made of. */
const PROPERTY_WORDS = /poison|edible|nourish|safe|sick|toxic|harm|heal|food|good|bad/i;
const TABLE_FIELDS = ['hungerRelief', 'sickTicks', 'effect'];

/**
 * Every place `text` mentions a material, with what stands next to it: up to 40
 * characters either side, cut at the nearest comma, newline or brace — the same
 * list item, line or JSON value. (A wider window catches the prompt's fixed
 * "HEALTH" and "safety" and the snapshot's `"sick":false`, which are about the
 * body, not the material.)
 */
function windowsAround(text: string, names: readonly string[]): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  const cut = /[,\n{}]/;
  for (const name of names) {
    for (let at = lower.indexOf(name.toLowerCase()); at >= 0; at = lower.indexOf(name.toLowerCase(), at + 1)) {
      const before = text.slice(Math.max(0, at - 40), at).split(cut).pop()!;
      const after = text.slice(at + name.length, at + name.length + 40).split(cut)[0]!;
      out.push(before + text.slice(at, at + name.length) + after);
    }
  }
  return out;
}

function expectNoLeak(label: string, text: string, materials: readonly UnknownMaterial[]): void {
  for (const field of TABLE_FIELDS) expect(text.includes(field), `${label} contains "${field}"`).toBe(false);
  for (const m of materials) expect(text.includes(JSON.stringify(m.effect)), `${label} contains ${m.name}'s effect`).toBe(false);
  for (const w of windowsAround(text, materials.flatMap((m) => [m.name, m.source]))) {
    expect(PROPERTY_WORDS.test(w), `${label}: "${w}"`).toBe(false);
  }
}

describe('(b) the hidden table does not leak to anything a mind is given', () => {
  it('a being among unknown nodes, carrying every unknown material: adapter, ThinkInput, prompt and memories', () => {
    const exp = new Experiment(OPTIONS);
    const materials = table(exp);
    const rt = rtOf(exp);
    const id = exp.agentIds[0]!;
    const node = nodeOf(exp, materials[0]!);
    exp.relocate(id, node.x + 0.4, node.y);
    exp.grantItems(id, Object.fromEntries(materials.map((m) => [m.name, 2])) as Partial<Record<ObjectKind, number>>);
    exp.advance(3);
    exp.relocate(id, node.x + 0.4, node.y);
    exp.makeConscious(id);
    const mind = exp.minds.get(id)!;
    const entity = exp.agentEntity(id)!;
    const snapshot = exp.perception.snapshotFor(exp.world, entity, exp.tick);
    const view = exp.perception.worldViewFor(exp.world, entity, exp.tick);
    const input = { ...enrichCulture(rt, mind.buildThinkInput(snapshot, view, 'periodic'), id, mind, true), ...mind.talkContext(view) };
    const prompt = buildThinkPrompt(input, rt.adapter);
    const promptText = `${prompt.system}\n${prompt.user}`;

    // Positive controls: the being does see the materials, by name.
    expect(view.resources.some((r) => r.kind === materials[0]!.source)).toBe(true);
    for (const m of materials) expect(promptText.includes(m.name)).toBe(true);
    expect(promptText.includes(materials[0]!.source)).toBe(true);

    // The adapter declares names with plain tags, and nothing else about them.
    for (const m of materials) {
      expect(rt.adapter.kindById.get(m.name)?.tags).toEqual(['object']);
      expect(rt.adapter.kindById.get(m.source)?.tags).toEqual(['source']);
    }
    expectNoLeak('adapter kinds', JSON.stringify(rt.adapter.kinds), materials);
    expectNoLeak('think input', JSON.stringify(encodeThinkInputPlaces(foragerGroundEdges.codec, input)), materials);
    expectNoLeak('prompt', promptText, materials);
    expectNoLeak('memories', JSON.stringify(mind.memory.all()), materials);
  });

  it('after eating, a memory holds the consequence (the hunger change) and no field of the table', () => {
    const exp = new Experiment(OPTIONS);
    const materials = table(exp);
    const id = exp.agentIds[0]!;
    const sickening = materials.find((m) => m.effect.sickTicks > 0)!;
    exp.provisionNeeds([id], { hunger: 80 });
    exp.grantItems(id, { [sickening.name]: 1 } as Partial<Record<ObjectKind, number>>);
    exp.body.setPlan(bodyOf(exp, id), [{ kind: 'Eat', objectKind: sickening.name as ObjectKind }]);
    exp.advance(1);
    const text = JSON.stringify(exp.minds.get(id)!.memory.all());
    for (const field of TABLE_FIELDS) expect(text.includes(field)).toBe(false);
    const ate = exp.minds.get(id)!.memory.all().find((m) => m.type === 'AteFood' && m.objectKind === sickening.name)!;
    expect(ate.needDeltas).toEqual({ hunger: -sickening.effect.hungerRelief });
    expect(exp.minds.get(id)!.memory.all().some((m) => m.type === 'BecameSick')).toBe(true);
  });
});

describe('(c) a person who eats each material gets exactly the table\'s effect', () => {
  it('through commandPerson', () => {
    const exp = new Experiment(OPTIONS);
    const materials = table(exp);
    const at = exp.agentEntity(exp.agentIds[0]!)!.components['Transform2D'] as { x: number; y: number };
    const pid = exp.embodyPerson({ x: at.x + 2, y: at.y })!;
    for (const m of materials) {
      exp.provisionNeeds([pid], { hunger: 90, health: 100, clearSickness: true });
      exp.grantItems(pid, { [m.name]: 1 } as Partial<Record<ObjectKind, number>>);
      const seen = eventsDuring(exp, () => {
        expect(exp.commandPerson(pid, { kind: 'Eat', objectKind: m.name })).toEqual({ accepted: true });
        exp.advance(1);
      });
      const ate = seen.find((e) => e.type === 'AteFood' && e.actorId === pid)!;
      expect(ate.payload['objectKind']).toBe(m.name);
      expect((ate.payload['needDeltas'] as { hunger: number }).hunger).toBeCloseTo(-m.effect.hungerRelief, 9);
      const sick = seen.filter((e) => e.type === 'BecameSick' && e.actorId === pid);
      expect(sick.length).toBe(m.effect.sickTicks > 0 ? 1 : 0);
      expect(bodyOf(exp, pid).sickUntil).toBe(m.effect.sickTicks > 0 ? ate.tick + m.effect.sickTicks : 0);
      expect(bodyOf(exp, pid).inventory[m.name as ObjectKind] ?? 0).toBe(0);
    }
  });

  it('a person gathers one unit from a node and carries the material', () => {
    const exp = new Experiment(OPTIONS);
    const m = table(exp)[0]!;
    const node = nodeOf(exp, m);
    const pid = exp.embodyPerson({ x: node.x + 0.4, y: node.y })!;
    exp.commandPerson(pid, { kind: 'Gather', targetId: node.id });
    exp.advance(1);
    expect(bodyOf(exp, pid).inventory[m.name as ObjectKind]).toBe(1);
    expect(exp.resourceNodes().find((n) => n.id === node.id)!.stock).toBe(5);
  });
});

/**
 * TEST DOUBLE, NOT A MIND: hands a being's body the plan "gather one unit from
 * this node, eat it", from outside, `cycles` times, 500 ticks apart, restoring
 * its needs and health each time. The being's own memories and learners do the
 * rest, through the normal pipeline. Returns the being's status for the given
 * rule after each cycle.
 */
function scriptedHands(material: UnknownMaterial, cycles: number, ruleKey: string): { exp: Experiment; id: number; statuses: string[] } {
  const exp = new Experiment({ seed: 'um-d', agentCount: 4, sharedGround: true, unknownMaterials: { seed: 'um-a' } });
  const id = exp.agentIds[0]!;
  const node = nodeOf(exp, material);
  const statuses: string[] = [];
  for (let c = 0; c < cycles; c++) {
    exp.provisionNeeds([id], { hunger: 50, safety: 10, health: 100, clearSickness: true });
    exp.relocate(id, node.x + 0.4, node.y);
    const plan: Intent[] = [
      { kind: 'Gather', targetId: node.id },
      { kind: 'Eat', objectKind: material.name as ObjectKind },
    ];
    exp.body.setPlan(bodyOf(exp, id), plan);
    exp.advance(500);
    statuses.push(exp.minds.get(id)!.knowledge.get(ruleKey)?.status ?? 'none');
  }
  return { exp, id, statuses };
}

function rulesAbout(exp: Experiment, id: number, m: UnknownMaterial): string[] {
  return (exp.discoveryReport()!.rows.find((r) => r.id === id && r.material === m.name)?.rules ?? []).map(
    (r) => `${r.ruleKey} ${r.status} ${r.origin} ${r.truth}`,
  );
}

/** What the built-in policy plans for a hungry being holding only `m`, with a node of `m` in reach. */
function reflexChoice(exp: Experiment, id: number, m: UnknownMaterial): Intent[] {
  const node = nodeOf(exp, m);
  exp.relocate(id, node.x + 0.4, node.y);
  const body = bodyOf(exp, id);
  body.inventory = { [m.name]: 3 } as GahallianBody['inventory'];
  exp.provisionNeeds([id], { hunger: 80, rest: 10, safety: 10, socialConnection: 10 });
  const entity = exp.agentEntity(id)!;
  const snapshot = exp.perception.snapshotFor(exp.world, entity, exp.tick);
  const view = exp.perception.worldViewFor(exp.world, entity, exp.tick);
  return exp.minds.get(id)!.think(snapshot, view, 'planCompleted').plan as Intent[];
}

describe('(d) machinery: what the existing learners form when a body is MADE to eat (test double, not discovery)', () => {
  const materials = new UnknownMaterials('um-a', foragerGroundAdapter).materials;

  it('a sickening material: AteFood(X)->BecameSick goes hypothesis, then held, graded true', () => {
    const m = materials.find((x) => x.effect.sickTicks > 0)!;
    const key = `seq:AteFood:${m.name}>BecameSick:*`;
    const { exp, id, statuses } = scriptedHands(m, 6, key);
    expect(statuses).toEqual(['none', 'hypothesis', 'hypothesis', 'held', 'held', 'held']);
    const rule = exp.discoveryReport()!.rows.find((r) => r.id === id && r.material === m.name)!.rules.find((r) => r.ruleKey === key)!;
    expect(rule).toMatchObject({ status: 'held', origin: 'experience', truth: 'true' });
    // Recorded as it is. Besides the one true rule, the test double's own rhythm (gather, eat, again 500 ticks
    // later at the same node) is mined too: "gathering it -> sick" (graded false) and orderings of its own steps.
    expect(rulesAbout(exp, id, m)).toEqual([
      `seq:GatherSucceeded:${m.name}>AteFood:${m.name} held experience unverified`,
      `seq:GatherSucceeded:${m.name}>BecameSick:* held experience false`,
      `${key} held experience true`,
      `seq:AteFood:${m.name}>GatherSucceeded:${m.name} held experience unverified`,
      `seq:BecameSick:*>GatherSucceeded:${m.name} held experience unverified`,
      `seq:BecameSick:*>AteFood:${m.name} held experience unverified`,
    ]);
    // The built-in policy does not eat it now. It did not before either: it never eats anything outside its fixed list.
    const plan = reflexChoice(exp, id, m);
    expect(plan.some((s) => s.kind === 'Eat' && s.objectKind === m.name)).toBe(false);
    const fresh = new Experiment({ seed: 'um-d', agentCount: 4, sharedGround: true, unknownMaterials: { seed: 'um-a' } });
    const before = reflexChoice(fresh, fresh.agentIds[0]!, m);
    expect(before.some((s) => s.kind === 'Eat' && s.objectKind === m.name)).toBe(false);
  });

  it('a material with no effect: no sickness rule forms', () => {
    const m = materials.find((x) => x.effect.sickTicks === 0 && x.effect.hungerRelief === 0)!;
    const { exp, id, statuses } = scriptedHands(m, 6, `seq:AteFood:${m.name}>BecameSick:*`);
    expect(statuses.every((s) => s === 'none')).toBe(true);
    // Recorded as it is: the test double's rhythm, and night exposure that happened to follow two of the cycles.
    expect(rulesAbout(exp, id, m)).toEqual([
      `seq:GatherSucceeded:${m.name}>AteFood:${m.name} held experience unverified`,
      `seq:AteFood:${m.name}>GatherSucceeded:${m.name} held experience unverified`,
      `seq:GatherSucceeded:${m.name}>SufferedExposure:* hypothesis experience unverified`,
      `seq:AteFood:${m.name}>SufferedExposure:* hypothesis experience unverified`,
    ]);
  });

  it('a nourishing material: no rule about it names hunger; only the object-blind "eating eases hunger" exists', () => {
    const m = materials.find((x) => x.effect.hungerRelief === 55)!;
    const { exp, id } = scriptedHands(m, 6, `seq:AteFood:${m.name}>BecameSick:*`);
    // Recorded as it is: nothing about what it did to hunger; the test double's rhythm; and "happens rarely at
    // night" because the double fed it by day.
    expect(rulesAbout(exp, id, m)).toEqual([
      `seq:GatherSucceeded:${m.name}>AteFood:${m.name} held experience unverified`,
      `seq:AteFood:${m.name}>GatherSucceeded:${m.name} held experience unverified`,
      `ctx:GatherSucceeded:${m.name}:night:negative held experience unverified`,
      `ctx:AteFood:${m.name}:night:negative held experience unverified`,
    ]);
    const hungerRules = exp.minds.get(id)!.knowledge.all().filter((k) => k.rule.kind === 'outcome-association' && k.rule.actionType === 'AteFood');
    // OutcomeMiner keys on event x feature x need: it pools every food the being ate, this one with the rest.
    for (const k of hungerRules) expect(k.ruleKey.startsWith('out:AteFood:')).toBe(true);
    expect(hungerRules.some((k) => k.ruleKey === 'out:AteFood:*:hunger:relieves')).toBe(true);
  });

  it('the grader knows only the table for unknown materials, and is unchanged for everything else', () => {
    const sick = materials.find((x) => x.effect.sickTicks > 0)!;
    const inert = materials.find((x) => x.effect.sickTicks === 0)!;
    const u = new UnknownMaterials('um-a', foragerGroundAdapter);
    const seq = (o: string) => ({ kind: 'succession' as const, causeType: 'AteFood', causeObject: o, effectType: 'BecameSick' });
    expect(classifyRuleTruth(seq(sick.name), u)).toBe('true');
    expect(classifyRuleTruth(seq(inert.name), u)).toBe('false');
    expect(classifyRuleTruth(seq('mushroomRed'), u)).toBe('true');
    expect(classifyRuleTruth(seq('berry'), u)).toBe('false');
    expect(classifyRuleTruth(seq(sick.name))).toBe('false'); // without the table it is any other "X -> sick"
  });
});

describe('(e) the discovery report counts what happened and changes nothing', () => {
  function scripted(callReport: boolean): { exp: Experiment; pid: number; reports: number } {
    const exp = new Experiment(OPTIONS);
    const materials = table(exp);
    const m0 = materials[0]!;
    const m1 = materials[1]!;
    const node = nodeOf(exp, m0);
    const pid = exp.embodyPerson({ x: node.x + 0.4, y: node.y })!;
    let reports = 0;
    const step = (intent: Parameters<Experiment['commandPerson']>[1]): void => {
      exp.commandPerson(pid, intent);
      exp.advance(2);
      if (callReport) {
        exp.discoveryReport();
        reports++;
      }
    };
    step({ kind: 'Gather', targetId: node.id });
    step({ kind: 'Gather', targetId: node.id });
    exp.provisionNeeds([pid], { hunger: 90 });
    step({ kind: 'Eat', objectKind: m0.name });
    exp.grantItems(pid, { [m1.name]: 2 } as Partial<Record<ObjectKind, number>>);
    step({ kind: 'Eat', objectKind: m1.name });
    step({ kind: 'Eat', objectKind: m1.name });
    step({ kind: 'Eat', objectKind: m1.name }); // nothing left: refused by the body, not counted
    exp.advance(300);
    return { exp, pid, reports };
  }

  it('counts match the events of a fixed scripted sequence', () => {
    const { exp, pid } = scripted(false);
    const [m0, m1] = table(exp);
    const rows = exp.discoveryReport()!.rows.filter((r) => r.id === pid);
    const row0 = rows.find((r) => r.material === m0!.name)!;
    const row1 = rows.find((r) => r.material === m1!.name)!;
    expect(row0).toMatchObject({ person: true, gathered: 2, eaten: 1, sickened: m0!.effect.sickTicks > 0 ? 1 : 0, rules: [], toldInWords: [] });
    expect(row0.hungerChange).toBeCloseTo(-m0!.effect.hungerRelief, 9);
    expect(row1).toMatchObject({ gathered: 0, eaten: 2, sickened: m1!.effect.sickTicks > 0 ? 2 : 0 });
    expect(rows.length).toBe(2);
  });

  it('calling it does not change the run', () => {
    const quiet = scripted(false);
    const loud = scripted(true);
    expect(loud.reports).toBe(6);
    expect(fingerprintOf(loud.exp)).toBe(fingerprintOf(quiet.exp));
  });
});

describe('(f) determinism', () => {
  function run(unknownSeed: string): string {
    const exp = new Experiment({ ...OPTIONS, unknownMaterials: { seed: unknownSeed } });
    const m = table(exp)[2]!;
    const node = nodeOf(exp, m);
    const pid = exp.embodyPerson({ x: node.x + 0.4, y: node.y })!;
    exp.commandPerson(pid, { kind: 'Gather', targetId: node.id });
    exp.advance(2);
    exp.commandPerson(pid, { kind: 'Eat', objectKind: m.name });
    exp.advance(1200);
    return fingerprintOf(exp);
  }

  it('same run seed, same option seed, same commands: same fingerprint; another option seed: another run', () => {
    expect(run('um-a')).toBe(run('um-a'));
    expect(run('um-b')).not.toBe(run('um-a'));
  });
});
