import { describe, expect, it } from 'vitest';
import { CLASSIC_SCALE, Experiment } from '../src/index.js';
import type { GahallianBody, PersonLedgerEntry, SimEvent } from '../src/index.js';
import type { Intent } from '../src/body/contract.js';
import type { Transform2D } from '../src/core/Transform2D.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * EMBODIMENT: a person enters the run as a body (`Experiment.embodyPerson`) —
 * a `GahallianBody` with no mind, off the roster — and acts through the same
 * gate and body a being's plan goes through (`commandPerson`). Everything
 * physical applies to it as to a being.
 */

const SEED = 'embodiment';

function world(agentCount = 3): Experiment {
  return new Experiment({ seed: SEED, agentCount });
}

function pos(exp: Experiment, id: number): Transform2D {
  return exp.world.getEntity(id)!.components['Transform2D'] as Transform2D;
}

function body(exp: Experiment, id: number): GahallianBody {
  return exp.agentBody(id)!;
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

/** Freeze a being for the next ticks: an Idle plan handed straight to its body (a test device, not a person's path). */
function hold(exp: Experiment, id: number, ticks = 400): void {
  exp.body.setPlan(body(exp, id), [{ kind: 'Idle', durationTicks: ticks }]);
}

function events(exp: Experiment): SimEvent[] {
  const seen: SimEvent[] = [];
  exp.bus.on((e) => seen.push(e));
  return seen;
}

describe('a person is a body in the run', () => {
  it('is an entity with a body, not on the roster and without a mind', () => {
    const exp = world();
    const p = dryPoint(exp);
    const alive = exp.aliveCount();
    const id = exp.embodyPerson({ ...p, name: 'Visitor' })!;
    expect(id).toBeGreaterThan(0);
    expect(body(exp, id).name).toBe('Visitor');
    expect(body(exp, id).alive).toBe(true);
    expect(exp.minds.has(id)).toBe(false);
    expect(exp.agentIds).not.toContain(id);
    expect(exp.people.has(id)).toBe(true);
    expect(exp.aliveCount()).toBe(alive);
    expect(exp.agentInfos().map((a) => a.id)).not.toContain(id);
  });

  it('(a) is seen by a being in range and not by one out of range; seenBy agrees', () => {
    const exp = world();
    const p = dryPoint(exp);
    const [near, far] = exp.agentIds;
    const id = exp.embodyPerson(p)!;
    const r = exp.perception.radius(exp.tick);
    exp.relocate(near!, p.x + 10, p.y);
    exp.relocate(far!, p.x + r + 5, p.y);
    const viewOf = (being: number) => exp.perception.worldViewFor(exp.world, exp.world.getEntity(being)!, exp.tick);
    expect(viewOf(near!).agents.map((a) => a.id)).toContain(id);
    expect(viewOf(far!).agents.map((a) => a.id)).not.toContain(id);
    const seen = exp.seenBy(id);
    expect(seen.map((s) => s.id)).toContain(near);
    expect(seen.map((s) => s.id)).not.toContain(far);
    expect(seen.find((s) => s.id === near)!.distance).toBeCloseTo(10, 6);
    // Every being seenBy lists has the person in its own world view, and no other being does.
    for (const being of exp.agentIds) {
      expect(viewOf(being).agents.some((a) => a.id === id)).toBe(seen.some((s) => s.id === being));
    }
  });

  it('(b) gets hungry at the same rate as a being, and Eat relieves it by the same amount', () => {
    const exp = world();
    const p = dryPoint(exp);
    const [being] = exp.agentIds;
    const id = exp.embodyPerson(p)!;
    exp.relocate(being!, p.x + 5, p.y);
    exp.provisionNeeds([id, being!], { hunger: 20 });
    hold(exp, being!);
    exp.advance(100);
    expect(body(exp, id).needs.hunger).toBe(body(exp, being!).needs.hunger);
    expect(body(exp, id).needs.hunger).toBeGreaterThan(20);

    exp.provisionNeeds([id, being!], { hunger: 50 });
    exp.grantItems(id, { berry: 1 });
    exp.grantItems(being!, { berry: 1 });
    expect(exp.commandPerson(id, { kind: 'Eat', objectKind: 'berry' })).toEqual({ accepted: true });
    exp.body.setPlan(body(exp, being!), [{ kind: 'Eat', objectKind: 'berry' }]);
    const seen = events(exp);
    exp.advance(1);
    expect(body(exp, id).needs.hunger).toBe(body(exp, being!).needs.hunger);
    expect(body(exp, id).needs.hunger).toBeLessThan(50);
    const ate = seen.filter((e) => e.type === 'AteFood');
    const deltaOf = (who: number) => (ate.find((e) => e.actorId === who)!.payload['needDeltas'] as { hunger: number }).hunger;
    expect(deltaOf(id)).toBe(deltaOf(being!));
    expect(body(exp, id).inventory.berry).toBeUndefined();
  });

  it('(c) MoveTo covers exactly moveSpeed per tick and stops at deep water like a being', () => {
    const exp = world();
    const p = dryPoint(exp);
    const id = exp.embodyPerson(p)!;
    exp.commandPerson(id, { kind: 'MoveTo', x: p.x + 30, y: p.y });
    exp.advance(1);
    expect(Math.hypot(pos(exp, id).x - p.x, pos(exp, id).y - p.y)).toBeCloseTo(CLASSIC_SCALE.moveSpeed, 9);
    exp.advance(4);
    expect(pos(exp, id).x - p.x).toBeCloseTo(CLASSIC_SCALE.moveSpeed * 5, 9);

    // A shore: deep water W, and a dry start S 6 units inland on the line from W to the middle.
    const g = exp.geography;
    let water: { x: number; y: number } | null = null;
    for (let x = g.edge + 5; x < g.span - g.edge && !water; x += 3) {
      for (let y = g.edge + 5; y < g.span - g.edge && !water; y += 3) if (g.isDeepWater(x, y)) water = { x, y };
    }
    expect(water).not.toBeNull();
    const ux = (g.origin.x - water!.x) / Math.hypot(g.origin.x - water!.x, g.origin.y - water!.y);
    const uy = (g.origin.y - water!.y) / Math.hypot(g.origin.x - water!.x, g.origin.y - water!.y);
    let k = 0;
    while (g.isDeepWater(water!.x + ux * k, water!.y + uy * k)) k += 0.25;
    const start = { x: water!.x + ux * (k + 6), y: water!.y + uy * (k + 6) };

    const [being] = exp.agentIds;
    exp.relocate(id, start.x, start.y);
    exp.relocate(being!, start.x, start.y);
    exp.provisionNeeds([id, being!], { hunger: 0, rest: 0, safety: 0 });
    exp.commandPerson(id, { kind: 'MoveTo', x: water!.x, y: water!.y });
    exp.body.setPlan(body(exp, being!), [{ kind: 'MoveTo', x: water!.x, y: water!.y }]);
    let ticks = 0;
    while (!body(exp, id).planDone && ticks < 100) {
      exp.advance(1);
      ticks++;
      expect(g.isDeepWater(pos(exp, id).x, pos(exp, id).y)).toBe(false);
    }
    expect(body(exp, id).planDone).toBe(true);
    expect(ticks).toBeLessThan(100);
    // The being, handed the same act at the same tick, stopped at the same point.
    expect(pos(exp, being!).x).toBe(pos(exp, id).x);
    expect(pos(exp, being!).y).toBe(pos(exp, id).y);
    // Still short of the water: the step that would have entered it was not taken.
    expect(Math.hypot(pos(exp, id).x - water!.x, pos(exp, id).y - water!.y)).toBeGreaterThan(CLASSIC_SCALE.arriveDistance);
  });

  it('(d) Gather: refused out of range, one stock for one unit in range, and an emptied node is seen empty', () => {
    const exp = world();
    const p = dryPoint(exp, 20);
    const tree = exp.resourceNodes()
      .filter((n) => n.kind === 'tree' && n.stock > 0)
      .sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0]!;
    const g = exp.geography;
    const at = [[4, 0], [-4, 0], [0, 4], [0, -4]].map(([dx, dy]) => ({ x: tree.x + dx!, y: tree.y + dy! })).find((q) => !g.isDeepWater(q.x, q.y))!;
    // Every being far from the tree, held still.
    for (const b of exp.agentIds) {
      exp.relocate(b, tree.x + 200, tree.y);
      hold(exp, b, 2000);
    }
    const id = exp.embodyPerson(at)!;
    const seen = events(exp);
    const node = () => exp.world.getEntity(tree.id)!.components['ResourceNode'] as { stock: number };
    const before = node().stock;

    expect(exp.commandPerson(id, { kind: 'Gather', targetId: tree.id })).toEqual({ accepted: true });
    exp.advance(1);
    const rejected = seen.find((e) => e.type === 'IntentRejected' && e.actorId === id);
    expect(rejected?.payload['reason']).toBe('out-of-range');
    expect(node().stock).toBe(before);
    expect(body(exp, id).inventory.wood).toBeUndefined();

    exp.relocate(id, tree.x + 1, tree.y);
    exp.commandPerson(id, { kind: 'Gather', targetId: tree.id });
    exp.advance(1);
    expect(node().stock).toBe(before - 1);
    expect(body(exp, id).inventory.wood).toBe(1);

    let guard = 0;
    while (node().stock > 0 && guard++ < 2000) {
      exp.commandPerson(id, { kind: 'Gather', targetId: tree.id });
      exp.advance(1);
    }
    expect(node().stock).toBe(0);
    expect(body(exp, id).inventory.wood).toBe(before);

    const [watcher] = exp.agentIds;
    exp.relocate(watcher!, tree.x + 8, tree.y);
    const view = exp.perception.worldViewFor(exp.world, exp.world.getEntity(watcher!)!, exp.tick);
    expect(view.resources.find((r) => r.id === tree.id)?.stock).toBe(0);
    expect(exp.resourceNodes().find((n) => n.id === tree.id)?.stock).toBe(0);

    seen.length = 0;
    exp.commandPerson(id, { kind: 'Gather', targetId: tree.id });
    exp.advance(1);
    expect(seen.some((e) => e.type === 'GatherFailed' && e.actorId === id && e.targetIds[0] === tree.id)).toBe(true);
    expect(body(exp, id).inventory.wood).toBe(before);
  });

  it('(e) Give moves exactly one unit either way, and the being remembers whom it came from', () => {
    const exp = world();
    const p = dryPoint(exp);
    const [being] = exp.agentIds;
    const id = exp.embodyPerson(p)!;
    exp.relocate(being!, p.x + 2, p.y);
    exp.provisionNeeds([id, being!], { hunger: 0 });
    hold(exp, being!);
    exp.grantItems(id, { wood: 3 }, 'add');
    const beingWood = body(exp, being!).inventory.wood ?? 0;

    expect(exp.commandPerson(id, { kind: 'Give', targetId: being!, objectKind: 'wood' })).toEqual({ accepted: true });
    exp.advance(1);
    expect(body(exp, id).inventory.wood).toBe(2);
    expect(body(exp, being!).inventory.wood).toBe(beingWood + 1);
    const tick = exp.tick - 1;
    const memory = exp.minds.get(being!)!.memory.all().find((m) => m.tick === tick && m.objectKind === 'wood' && m.subjects.includes(id));
    expect(memory).toBeDefined();

    exp.body.setPlan(body(exp, being!), [{ kind: 'Give', targetId: id, objectKind: 'wood' } as Intent]);
    exp.advance(1);
    expect(body(exp, id).inventory.wood).toBe(3);
    expect(body(exp, being!).inventory.wood ?? 0).toBe(beingWood);

    // Out of the give range, refused by the body.
    exp.relocate(being!, p.x + CLASSIC_SCALE.giveRange + 2, p.y);
    hold(exp, being!);
    const seen = events(exp);
    exp.commandPerson(id, { kind: 'Give', targetId: being!, objectKind: 'wood' });
    exp.advance(1);
    expect(seen.find((e) => e.type === 'IntentRejected' && e.actorId === id)?.payload['reason']).toBe('no-receiver');
    expect(body(exp, id).inventory.wood).toBe(3);
  });

  it('(f) Speak is heard only in earshot, from the person\'s id; a being\'s speech lists the person among its hearers', () => {
    const exp = world();
    const p = dryPoint(exp);
    const [near, far, speaker] = exp.agentIds;
    const id = exp.embodyPerson(p)!;
    const r = exp.perception.radius(exp.tick);
    exp.relocate(near!, p.x + 10, p.y);
    exp.relocate(far!, p.x + r + 10, p.y);
    exp.relocate(speaker!, p.x, p.y + 15);
    for (const b of exp.agentIds) hold(exp, b);
    const seen = events(exp);

    expect(exp.commandPerson(id, { kind: 'Speak', text: '  Hello there.  ' })).toEqual({ accepted: true });
    expect(exp.commandPerson(id, { kind: 'Speak', text: '   ' })).toEqual({ accepted: false, reason: 'nothing-to-say' });
    expect(exp.commandPerson(id, { kind: 'Speak', text: 'Hello there.' })).toEqual({ accepted: true });
    exp.advance(1);
    const said = seen.find((e) => e.type === 'UtteranceSpoken' && e.actorId === id)!;
    expect(said).toBeDefined();
    expect((said.payload['utterance'] as { text: string }).text).toBe('Hello there.');

    const heardBy = (being: number) => {
      const entity = exp.world.getEntity(being)!;
      const input = exp.minds.get(being)!.buildThinkInput(
        exp.perception.snapshotFor(exp.world, entity, exp.tick),
        exp.perception.worldViewFor(exp.world, entity, exp.tick),
        'periodic',
      );
      return input.heard ?? [];
    };
    expect(heardBy(near!).some((h) => h.speakerId === id && h.text === 'Hello there.' && !h.fromOutside)).toBe(true);
    expect(heardBy(far!).some((h) => h.speakerId === id)).toBe(false);

    let hearers: ReturnType<Experiment['hearersOf']> = [];
    exp.bus.on((e) => {
      if (e.type === 'UtteranceSpoken' && e.actorId === speaker) hearers = exp.hearersOf(e);
    });
    exp.body.setPlan(body(exp, speaker!), [{ kind: 'Speak', utterance: { speechAct: 'inform', text: 'Who is there?' } }]);
    exp.advance(1);
    const you = hearers.find((h) => h.id === id);
    expect(you?.person).toBe(true);
    expect(you?.distance).toBeCloseTo(15, 6);
    expect(hearers.find((h) => h.id === near)?.person).toBeUndefined();
    expect(hearers.some((h) => h.id === far)).toBe(false);

    // The person who has not entered still speaks from outside, as before.
    expect(exp.sayAt('From nowhere.', p.x, p.y)).not.toBeNull();
  });

  it('(g) is deterministic: same seed and commands at the same ticks give the same fingerprint; the ledger replays it', () => {
    const drive = (exp: Experiment): void => {
      exp.advance(120);
      const p = dryPoint(exp);
      const id = exp.embodyPerson({ ...p, name: 'Walker' })!;
      exp.commandPerson(id, { kind: 'MoveTo', x: p.x + 12, y: p.y + 5 });
      exp.advance(40);
      exp.commandPerson(id, { kind: 'Speak', text: 'Anyone?' });
      exp.advance(3);
      exp.commandPerson(id, { kind: 'Dig' });
      exp.advance(2);
      exp.commandPerson(id, { kind: 'Idle', durationTicks: 20 });
      exp.advance(200);
      exp.removePerson(id);
      exp.advance(300);
    };
    const a = world(6);
    drive(a);
    const b = world(6);
    drive(b);
    expect(fingerprintOf(a)).toBe(fingerprintOf(b));
    expect(a.people.size).toBe(0);

    // Replay from the seed and the person log alone.
    const log = a.personLog();
    expect(log.map((e) => e.action)).toEqual(['enter', 'command', 'command', 'command', 'command', 'leave']);
    const c = world(6);
    const ids = new Map<number, number>();
    for (const entry of log as PersonLedgerEntry[]) {
      c.advance(entry.tick - c.tick);
      if (entry.action === 'enter') ids.set(entry.personId, c.embodyPerson({ x: entry.x, y: entry.y, name: entry.name })!);
      else if (entry.action === 'leave') c.removePerson(ids.get(entry.personId)!);
      else c.commandPerson(ids.get(entry.personId)!, entry.intent as { kind: string });
    }
    c.advance(a.tick - c.tick);
    expect(fingerprintOf(c)).toBe(fingerprintOf(a));

    // A run with a person is a different run from one without.
    const d = world(6);
    d.advance(a.tick);
    expect(fingerprintOf(d)).not.toBe(fingerprintOf(a));
  });

  it('(h) a person can starve to death, and the run carries on', () => {
    const exp = world();
    const p = dryPoint(exp);
    const id = exp.embodyPerson(p)!;
    exp.grantItems(id, { stone: 2 });
    exp.provisionNeeds([id], { hunger: 100, health: 0.5 });
    const seen = events(exp);
    let guard = 0;
    while (body(exp, id).alive && guard++ < 100) exp.advance(1);
    expect(body(exp, id).alive).toBe(false);
    const died = seen.find((e) => e.type === 'AgentDied' && e.actorId === id)!;
    expect(died.payload['cause']).toBe('starvation');
    // Its things fall where it died, as a being's do.
    expect(exp.structures().some((s) => s.builtBy === id && s.kind === 'container')).toBe(true);
    expect(exp.commandPerson(id, { kind: 'Idle' })).toEqual({ accepted: false, reason: 'dead' });
    expect(exp.seenBy(id)).toEqual([]);
    exp.advance(50);
    expect(exp.removePerson(id)).toBe(true);
    expect(exp.world.getEntity(id)).toBeUndefined();
    expect(exp.commandPerson(id, { kind: 'Idle' })).toEqual({ accepted: false, reason: 'not-a-person' });
    exp.advance(50);
  });

  it('(i) the census, analysis and reports run with a person present', () => {
    const exp = world(6);
    exp.advance(200);
    const p = dryPoint(exp);
    const id = exp.embodyPerson(p)!;
    exp.commandPerson(id, { kind: 'MoveTo', x: p.x + 20, y: p.y });
    exp.advance(600);
    expect(exp.agentInfos().some((a) => a.id === id)).toBe(false);
    // The inspector reads the body; there is no mind behind it.
    const detail = exp.agentDetail(id)!;
    expect(detail.name).toBe('Person');
    expect(detail.knowledge).toEqual([]);
    expect(detail.archetype).toBeNull();
    expect(() => {
      exp.analysis();
      exp.society();
      exp.culture();
      exp.myth();
      exp.sacredPlaces();
      exp.leadership();
      exp.institutions();
      exp.beliefBehavior();
      exp.agentKnowledge();
      exp.totalKnowledge();
    }).not.toThrow();
    expect(exp.aliveCount()).toBe(exp.agentIds.filter((a) => exp.agentBody(a)?.alive).length);
  });
});
