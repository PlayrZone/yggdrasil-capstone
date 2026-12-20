import { describe, expect, it } from 'vitest';
import type { SimEvent } from '@yggdrasil/engine';
import { SimHost, type HostPort } from '../src/renderer/sim/host.js';
import { InteractionRecord, interactionOf, type Interaction } from '../src/renderer/sim/inspection.js';
import { MEMORY_PAGE, type InspectionWire, type SimMessage } from '../src/renderer/sim/protocol.js';

/** Collects what the host would post. */
class Recorder implements HostPort {
  readonly messages: SimMessage[] = [];

  post(message: SimMessage): void {
    this.messages.push(message);
  }

  last<K extends SimMessage['kind']>(kind: K): Extract<SimMessage, { kind: K }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.kind === kind) return m as Extract<SimMessage, { kind: K }>;
    }
    return undefined;
  }
}

function boot(seed: string, population: number): { host: SimHost; port: Recorder; runFor: (pumps: number) => void } {
  const port = new Recorder();
  let t = 1000;
  const host = new SimHost(port, () => t);
  host.handle({ kind: 'create', seed, population, llm: null, groundBlockM: null });
  const runFor = (pumps: number): void => {
    host.handle({ kind: 'speed', mult: 30 });
    host.handle({ kind: 'run', running: true });
    for (let i = 0; i < pumps; i++) {
      t += 100;
      host.pump();
    }
    host.handle({ kind: 'run', running: false });
  };
  return { host, port, runFor };
}

let reqId = 0;
function inspect(host: SimHost, port: Recorder, id: number, memoryOffset = 0): InspectionWire | null {
  const asked = ++reqId;
  host.handle({ kind: 'query', reqId: asked, request: { name: 'inspect', id, memoryOffset } });
  const r = port.last('query-result')!;
  expect(r).toMatchObject({ reqId: asked, name: 'inspect' });
  return r.result as InspectionWire | null;
}

function entry(partial: Partial<Interaction>): Interaction {
  return { tick: 0, day: 1, who: 7, act: 'Gather', event: 'GatherSucceeded', what: null, targetId: null, x: 0, y: 0, ok: true, reason: null, ...partial };
}

describe('the interaction record', () => {
  it('lists a scripted sequence of the person’s acts exactly, with the engine’s reasons, and counts them', () => {
    const { host, port, runFor } = boot('inspect-person', 2);
    const exp = host.experiment!;
    const o = exp.geography.origin;
    let dx = 0;
    while (exp.geography.isDeepWater(o.x + dx, o.y)) dx += 5;
    host.handle({ kind: 'enter', x: o.x + dx, y: o.y });
    const pid = port.last('frame')!.person!.id;
    const byPerson: SimEvent[] = [];
    exp.bus.on((e) => {
      if (e.actorId === pid) byPerson.push(e);
    });

    const trees = exp.resourceNodes().filter((n) => n.kind === 'tree' && n.stock > 1);
    const near = trees.sort((a, b) => Math.hypot(a.x - o.x, a.y - o.y) - Math.hypot(b.x - o.x, b.y - o.y))[0]!;
    exp.relocate(pid, near.x + 1, near.y);
    const far = trees.find((n) => Math.hypot(n.x - near.x, n.y - near.y) > 20)!;
    const at = exp.world.getEntity(pid)!.components['Transform2D'] as { x: number; y: number };

    // 1. a gather that succeeds; 2. a gather out of reach; 3. a dig; 4. a place of something it does not carry.
    host.handle({ kind: 'person', intent: { kind: 'Gather', targetId: near.id } });
    runFor(3);
    host.handle({ kind: 'person', intent: { kind: 'Gather', targetId: far.id } });
    runFor(3);
    host.handle({ kind: 'person', intent: { kind: 'Dig', x: at.x + 1, y: at.y } });
    runFor(3);
    const dug = byPerson.find((e) => e.type === 'DugGround')!.payload['objectKind'] as string;
    const notCarried = dug === 'stone' ? 'clay' : 'stone';
    expect(exp.agentBody(pid)!.inventory[notCarried as 'stone'] ?? 0).toBe(0);
    host.handle({ kind: 'person', intent: { kind: 'Place', x: at.x - 1, y: at.y, objectKind: notCarried } });
    runFor(3);

    const seen = inspect(host, port, pid)!;
    const oldestFirst = [...seen.interactions.recent].reverse();
    expect(oldestFirst).toMatchObject([
      { who: pid, act: 'Gather', event: 'GatherSucceeded', what: 'wood', targetId: near.id, ok: true, reason: null },
      { who: pid, act: 'Gather', event: 'IntentRejected', what: null, targetId: null, ok: false, reason: 'out-of-range' },
      { who: pid, act: 'Dig', event: 'DugGround', what: dug, ok: true, reason: null },
      { who: pid, act: 'Place', event: 'IntentRejected', ok: false, reason: 'not-in-inventory' },
    ]);
    // Every field is the event's own: tick, day, where.
    expect(oldestFirst).toEqual(byPerson.map(interactionOf).filter((i) => i !== null));
    expect(seen.interactions.counts).toEqual([
      { act: 'Dig', ok: 1, failed: 0 },
      { act: 'Gather', ok: 1, failed: 1 },
      { act: 'Place', ok: 0, failed: 1 },
    ]);
    expect(seen.interactions.recordDropped).toBe(0);

    // Its decisions are its four accepted commands; it has no mind, so no goals and no memories.
    expect(seen.person).toBe(true);
    expect(seen.goals).toBeNull();
    expect(seen.memories).toBeNull();
    expect(seen.decisions.total).toBe(4);
    expect(seen.decisions.recent.map((r) => [r.decider, r.plan[0]!.kind])).toEqual([
      ['person', 'Place'],
      ['person', 'Dig'],
      ['person', 'Gather'],
      ['person', 'Gather'],
    ]);
  });

  it('drops the oldest entries at its cap and counts every one it dropped; the per-body counts include them', () => {
    const record = new InteractionRecord(3);
    for (let i = 0; i < 5; i++) record.add(entry({ tick: i, ok: i % 2 === 0 }));
    record.add(entry({ tick: 5, who: 8 }));
    expect(record.size).toBe(3);
    expect(record.dropped).toBe(3);
    expect(record.all().map((e) => e.tick)).toEqual([3, 4, 5]);
    expect(record.recentFor(7, 10).map((e) => e.tick)).toEqual([4, 3]);
    expect(record.countsFor(7)).toEqual([{ act: 'Gather', ok: 3, failed: 2 }]);
    expect(record.countsFor(8)).toEqual([{ act: 'Gather', ok: 1, failed: 0 }]);
  });

  it('takes physical acts and refusals only: no speech, no consequence', () => {
    const ev = (type: string, payload: Record<string, unknown> = {}): SimEvent => ({ tick: 1, type, actorId: 3, targetIds: [], x: 1, y: 2, payload });
    expect(interactionOf(ev('IntentRejected', { intentKind: 'Speak', reason: 'nothing-to-say' }))).toBeNull();
    expect(interactionOf(ev('UtteranceSpoken'))).toBeNull();
    expect(interactionOf(ev('BecameSick'))).toBeNull();
    expect(interactionOf(ev('NodeExhausted'))).toBeNull();
    expect(interactionOf(ev('GatherSucceeded', { objectKind: 'stone', dug: true }))).toMatchObject({ act: 'Dig', ok: true, what: 'stone' });
    expect(interactionOf(ev('GatherFailed', { nodeKind: 'berryBush' }))).toMatchObject({ act: 'Gather', ok: false, what: 'berryBush', reason: null });
  });
});

describe('the inspect query for a being', () => {
  it('returns its own memories newest first and pages back through them; its decisions and plan are the run’s', () => {
    const { host, port } = boot('inspect-memories', 12);
    const exp = host.experiment!;
    exp.advance(2400 * 2);
    const id = exp.agentIds.find((a) => (exp.minds.get(a)!.memory.all().length > MEMORY_PAGE * 2) && exp.agentBody(a)!.alive)!;
    expect(id).toBeDefined();
    const newestFirst = exp.minds.get(id)!.memory.all().map((m) => m.id).reverse();

    const first = inspect(host, port, id, 0)!;
    expect(first.memories!.held).toBe(newestFirst.length);
    expect(first.memories!.page.map((m) => m.id)).toEqual(newestFirst.slice(0, MEMORY_PAGE));
    const second = inspect(host, port, id, MEMORY_PAGE)!;
    expect(second.memories!.offset).toBe(MEMORY_PAGE);
    expect(second.memories!.page.map((m) => m.id)).toEqual(newestFirst.slice(MEMORY_PAGE, MEMORY_PAGE * 2));
    expect(inspect(host, port, id, newestFirst.length)!.memories!.page).toEqual([]);
    const m = exp.minds.get(id)!.memory.get(first.memories!.page[0]!.id)!;
    expect(first.memories!.page[0]).toMatchObject({ tick: m.tick, type: m.type, origin: m.origin, importance: m.importance, objectKind: m.objectKind ?? null });

    const body = exp.agentBody(id)!;
    expect(first.person).toBe(false);
    expect(first.goals).toEqual(exp.minds.get(id)!.goals.map((g) => ({ id: g.id, description: g.description, need: g.need ?? null })));
    expect(first.plan.step).toBe(body.planStep);
    expect(first.plan.steps.map((s) => s['kind'])).toEqual(body.plan.map((s) => s.kind));
    expect(first.decisions.total).toBeGreaterThan(0);
    expect(first.decisions.recent[0]!.decider).toBe('policy');
    expect(first.decisions.recent.length).toBeLessThanOrEqual(20);
    expect(inspect(host, port, 999_999)).toBeNull();
  });
});
