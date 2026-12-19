import { describe, expect, it } from 'vitest';
import { CLASSIC_SCALE, Experiment, buildThinkPrompt, foragerGroundAdapter } from '../src/index.js';
import type { GahallianBody, SimEvent } from '../src/index.js';
import type { Transform2D } from '../src/core/Transform2D.js';
import { pointOf } from '../src/worlds/forager/space.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * SHARED GROUND (Milestone 6): with `sharedGround` the run owns its ground
 * edits. A person's body and a being dig and place under the same reach, the
 * changes are events at a place that witnesses remember, and hosts can read
 * them. The off path is pinned in `ground-off.test.ts`.
 */

const SEED = 'ground';
/** The lab's block size (Gahalla voxels), so these runs are the ones the lab makes. */
const CELL = 0.75;

function world(agentCount = 3, seed = SEED): Experiment {
  return new Experiment({ seed, agentCount, sharedGround: true, groundCellSize: CELL, groundBlockHeight: CELL });
}

function pos(exp: Experiment, id: number): Transform2D {
  return exp.world.getEntity(id)!.components['Transform2D'] as Transform2D;
}

function body(exp: Experiment, id: number): GahallianBody {
  return exp.agentBody(id)!;
}

/** Freeze a being: an Idle plan handed straight to its body (a test device, not a person's path). */
function hold(exp: Experiment, id: number, ticks = 400): void {
  exp.body.setPlan(body(exp, id), [{ kind: 'Idle', durationTicks: ticks }]);
}

function events(exp: Experiment): SimEvent[] {
  const seen: SimEvent[] = [];
  exp.bus.on((e) => seen.push(e));
  return seen;
}

/**
 * A dry point, `room` metres from deep water and the world's wall, that meets
 * `ok` — scanned outward from the plane's middle, so it is the same point every run.
 */
function spot(exp: Experiment, ok: (x: number, y: number) => boolean = () => true, room = 40): { x: number; y: number } {
  const g = exp.geography;
  for (let r = 0; r < g.span / 2; r += 5) {
    for (let a = 0; a < 16; a++) {
      const x = g.origin.x + r * Math.cos((a / 16) * Math.PI * 2);
      const y = g.origin.y + r * Math.sin((a / 16) * Math.PI * 2);
      if (x - room <= g.edge || y - room <= g.edge || x + room >= g.span - g.edge || y + room >= g.span - g.edge) continue;
      let dry = true;
      for (let dx = -room; dx <= room && dry; dx += 4) {
        for (let dy = -room; dy <= room && dry; dy += 4) if (g.isDeepWater(x + dx, y + dy)) dry = false;
      }
      if (dry && ok(x, y)) return { x, y };
    }
  }
  throw new Error('no such spot');
}

/** The middle of the cell a point falls in. */
function cellMiddle(x: number, y: number): { x: number; y: number } {
  return { x: (Math.floor(x / CELL) + 0.5) * CELL, y: (Math.floor(y / CELL) + 0.5) * CELL };
}

describe('the run owns its ground, and both kinds of body change it', () => {
  it('(a) a person digs a cell in reach; the layer shows it and the yield is Dig’s own rule; out of reach is refused', () => {
    const exp = world();
    const p = spot(exp);
    for (const b of exp.agentIds) hold(exp, b);
    const id = exp.embodyPerson(p)!;
    const seen = events(exp);
    const at = pos(exp, id);
    const target = { x: at.x + 1.5, y: at.y };
    const nearWater = exp.perception.contextAt(exp.world, at.x, at.y, exp.tick).nearWater;

    expect(exp.commandPerson(id, { kind: 'Dig', x: target.x, y: target.y })).toEqual({ accepted: true });
    exp.advance(1);
    const cell = { x: Math.floor(target.x / CELL), y: Math.floor(target.y / CELL) };
    expect(exp.groundEdits()).toEqual([{ ...cell, dug: 1, placed: [] }]);
    const yieldKind = nearWater ? 'clay' : 'stone';
    expect(body(exp, id).inventory[yieldKind]).toBe(1);
    const dug = seen.find((e) => e.type === 'DugGround' && e.actorId === id)!;
    expect(dug.payload).toEqual({ objectKind: yieldKind, cellX: cell.x, cellY: cell.y, level: -1 });
    expect({ x: dug.x, y: dug.y }).toEqual(cellMiddle(target.x, target.y));

    // With no point, Dig takes a neighbouring cell (the first is east), never the one under the body.
    exp.commandPerson(id, { kind: 'Dig' });
    exp.advance(1);
    const east = { x: Math.floor(at.x / CELL) + 1, y: Math.floor(at.y / CELL) };
    expect(exp.groundEdits()).toContainEqual({ ...east, dug: 1, placed: [] });

    exp.commandPerson(id, { kind: 'Dig', x: at.x + 10, y: at.y });
    exp.advance(1);
    const refused = seen.find((e) => e.type === 'IntentRejected' && e.actorId === id)!;
    expect(refused.payload).toEqual({ intentKind: 'Dig', reason: 'out-of-range' });
    expect(exp.groundEdits()).toHaveLength(2);
    expect(body(exp, id).inventory[yieldKind]).toBe(2);
  });

  it('(b) a person places a carried stone; the inventory loses one; digging it gives the stone back', () => {
    const exp = world();
    const p = spot(exp);
    for (const b of exp.agentIds) hold(exp, b);
    const id = exp.embodyPerson(p)!;
    const seen = events(exp);
    const at = pos(exp, id);
    const target = { x: at.x, y: at.y + 1.5 };
    const cell = { x: Math.floor(target.x / CELL), y: Math.floor(target.y / CELL) };
    const reasons = (): unknown[] => seen.filter((e) => e.type === 'IntentRejected').map((e) => e.payload['reason']);

    exp.commandPerson(id, { kind: 'Place', x: target.x, y: target.y, objectKind: 'stone' });
    exp.advance(1);
    expect(reasons()).toEqual(['not-in-inventory']);

    exp.grantItems(id, { stone: 2 }, 'add');
    exp.commandPerson(id, { kind: 'Place', x: target.x, y: target.y, objectKind: 'stone' });
    exp.advance(1);
    expect(body(exp, id).inventory.stone).toBe(1);
    expect(exp.groundEdits()).toEqual([{ ...cell, dug: 0, placed: ['stone'] }]);
    const placed = seen.find((e) => e.type === 'PlacedBlock')!;
    expect(placed.payload).toEqual({ objectKind: 'stone', cellX: cell.x, cellY: cell.y, level: 1 });

    // Not without a point, not on the cell its own body stands in, not out of reach, not a material that is not a block.
    exp.commandPerson(id, { kind: 'Place', objectKind: 'stone' });
    exp.advance(1);
    exp.commandPerson(id, { kind: 'Place', x: at.x, y: at.y, objectKind: 'stone' });
    exp.advance(1);
    exp.commandPerson(id, { kind: 'Place', x: at.x + 10, y: at.y, objectKind: 'stone' });
    exp.advance(1);
    exp.grantItems(id, { berry: 1 }, 'add');
    exp.commandPerson(id, { kind: 'Place', x: target.x, y: target.y, objectKind: 'berry' });
    exp.advance(1);
    expect(reasons()).toEqual(['not-in-inventory', 'no-target', 'occupied', 'out-of-range', 'not-placeable']);
    expect(body(exp, id).inventory.stone).toBe(1);

    exp.commandPerson(id, { kind: 'Dig', x: target.x, y: target.y });
    exp.advance(1);
    expect(body(exp, id).inventory.stone).toBe(2);
    expect(exp.groundEdits()).toEqual([]);
    expect(seen.filter((e) => e.type === 'DugGround').at(-1)!.payload).toEqual({ objectKind: 'stone', cellX: cell.x, cellY: cell.y, level: 0 });
  });

  it('(a2) an unaimed Dig never digs under the body: E to its floor, then N; all eight neighbours are within reach', () => {
    for (const size of [CELL, 1]) {
      const exp = new Experiment({ seed: SEED, agentCount: 3, sharedGround: true, groundCellSize: size, groundBlockHeight: size });
      const p = spot(exp);
      for (const b of exp.agentIds) hold(exp, b);
      const id = exp.embodyPerson(p)!;
      const at = pos(exp, id);
      const own = { x: Math.floor(at.x / size), y: Math.floor(at.y / size) };
      // Reach is checked in the engine, not assumed: even from the far corner of its own cell the farthest neighbour's middle is in reach.
      expect(Math.hypot(1.5 * size, 1.5 * size)).toBeLessThanOrEqual(CLASSIC_SCALE.interactRange); // these runs are classic scale
      for (let i = 0; i < 9; i++) {
        exp.commandPerson(id, { kind: 'Dig' });
        exp.advance(1);
      }
      expect(pos(exp, id)).toMatchObject({ x: at.x, y: at.y });
      expect(exp.groundEdits()).toEqual([
        { x: own.x + 1, y: own.y, dug: 8, placed: [] }, // east, down to the floor (GROUND_MAX_DEPTH)
        { x: own.x, y: own.y - 1, dug: 1, placed: [] }, // then north (−y)
      ]);
    }
  });

  it('(c) a being in sight remembers the person’s dig, where and by whom; one out of range does not; its view and prompt say the ground changed', () => {
    const exp = world();
    const p = spot(exp);
    const [near, far] = exp.agentIds;
    const id = exp.embodyPerson(p)!;
    const r = exp.perception.radius(exp.tick);
    exp.relocate(near!, p.x + 10, p.y);
    exp.relocate(far!, p.x + r + 10, p.y);
    for (const b of exp.agentIds) hold(exp, b);
    const at = pos(exp, id);

    exp.commandPerson(id, { kind: 'Dig', x: at.x, y: at.y + 1.5 });
    exp.advance(1);
    const middle = cellMiddle(at.x, at.y + 1.5);
    const memoriesOf = (being: number) => exp.minds.get(being)!.memory.all().filter((m) => m.type === 'DugGround');
    const seenDig = memoriesOf(near!);
    expect(seenDig).toHaveLength(1);
    expect(seenDig[0]!.subjects).toEqual([id]);
    expect(seenDig[0]!.origin).toBe('observation');
    expect(pointOf(seenDig[0]!.place!)).toEqual(middle);
    expect(memoriesOf(far!)).toEqual([]);

    const entity = exp.world.getEntity(near!)!;
    const view = exp.perception.worldViewFor(exp.world, entity, exp.tick);
    expect(view.ground).toHaveLength(1);
    expect(view.ground![0]!.level).toBe(-1);
    expect(exp.perception.worldViewFor(exp.world, exp.world.getEntity(far!)!, exp.tick).ground).toBeUndefined();
    const input = exp.minds.get(near!)!.buildThinkInput(exp.perception.snapshotFor(exp.world, entity, exp.tick), view, 'periodic');
    const prompt = buildThinkPrompt(input, foragerGroundAdapter);
    expect(prompt.user).toContain('  changed ground: 1 spot(s) — 1 dug lower, 0 built higher');
    expect(prompt.system).toContain('Place{objectKind,x,y}');
    expect(prompt.system).toContain('Dig{x?,y?}');
  });

  it('(d) a being digs through the built-in policy’s own path, and a host reading changes since a cursor gets it', () => {
    const exp = world(3);
    const stoneNodes = exp.resourceNodes().filter((n) => n.kind === 'stoneDeposit');
    const r = exp.perception.radius(0) + 10;
    // No stone deposit in sight and not near water (by water, Dig yields clay, not the stone a handaxe needs).
    const p = spot(exp, (x, y) =>
      stoneNodes.every((n) => Math.hypot(n.x - x, n.y - y) > r) && !exp.perception.contextAt(exp.world, x, y, 0).nearWater,
    );
    const [maker, ...rest] = exp.agentIds;
    for (const b of rest) exp.relocate(b, p.x + 300, p.y); // out of the way, so no company or hunger draws it off
    exp.relocate(maker!, p.x, p.y);
    // The ledgered interventions: the skill of a handaxe (stone + fiber), and needs at rest so no need comes first.
    exp.seedRecipe('handaxe', [maker!]);
    exp.provisionNeeds([maker!], { hunger: 0, rest: 0, safety: 0, socialConnection: 0 });
    const { cursor } = exp.groundChangesSince(0);
    expect(cursor).toBe(0);
    const seen = events(exp);
    const found: { at: { x: number; y: number } | null } = { at: null };
    exp.bus.on((e) => {
      if (e.type === 'DugGround' && e.actorId === maker && found.at === null) found.at = { ...pos(exp, maker!) };
    });
    for (let i = 0; i < 40 && found.at === null; i++) exp.advance(25);
    const standing = found.at;
    expect(standing).not.toBeNull();
    const dig = seen.find((e) => e.type === 'DugGround' && e.actorId === maker)!;
    expect(dig.payload['objectKind']).toBe('stone');
    // The policy's Dig has no point: it takes the cell beside the being (east first), not the one it stands on.
    const own = { x: Math.floor(standing!.x / CELL), y: Math.floor(standing!.y / CELL) };
    const cell = { x: own.x + 1, y: own.y };
    expect({ x: dig.payload['cellX'], y: dig.payload['cellY'] }).toEqual(cell);
    expect(exp.groundEdits().some((c) => c.x === own.x && c.y === own.y)).toBe(false);
    const changes = exp.groundChangesSince(cursor);
    expect(changes.cells.some((c) => c.x === cell.x && c.y === cell.y && c.dug >= 1)).toBe(true);
    expect(changes.cursor).toBeGreaterThan(cursor);
    expect(exp.groundChangesSince(changes.cursor).cells).toEqual([]);
  });

  it('(e) the gather that empties a node leaves a witness a memory that it is used up; its view shows the node at stock 0', () => {
    const exp = world();
    const p = spot(exp, (x, y) => exp.resourceNodes().some((n) => n.kind === 'tree' && Math.hypot(n.x - x, n.y - y) < 30));
    const tree = exp.resourceNodes().filter((n) => n.kind === 'tree').sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0]!;
    const id = exp.embodyPerson({ x: tree.x + 1, y: tree.y })!;
    const [watcher] = exp.agentIds;
    exp.relocate(watcher!, tree.x + 12, tree.y);
    const seen = events(exp);
    let guard = 0;
    while (!seen.some((e) => e.type === 'NodeExhausted') && guard++ < 60) {
      for (const b of exp.agentIds) hold(exp, b);
      exp.commandPerson(id, { kind: 'Gather', targetId: tree.id });
      exp.advance(1);
    }
    const done = seen.find((e) => e.type === 'NodeExhausted')!;
    expect(done).toBeDefined();
    expect(done.actorId).toBe(id);
    expect(done.targetIds).toEqual([tree.id]);
    expect(done.payload).toEqual({ objectKind: 'tree' });
    expect({ x: done.x, y: done.y }).toEqual({ x: tree.x, y: tree.y }); // at the node
    // Exactly one, after the gather that took the last unit.
    expect(seen.filter((e) => e.type === 'NodeExhausted')).toHaveLength(1);
    const memory = exp.minds.get(watcher!)!.memory.all().find((m) => m.type === 'NodeExhausted')!;
    expect(memory.objectKind).toBe('tree');
    expect(memory.subjects).toContain(id);
    const view = exp.perception.worldViewFor(exp.world, exp.world.getEntity(watcher!)!, exp.tick);
    expect(view.resources.find((n) => n.id === tree.id)?.stock).toBe(0);
  });

  it('(f) is deterministic: same seed and the same commands give the same edits and fingerprint', () => {
    const drive = (): Experiment => {
      const exp = world(6, 'ground-f');
      exp.advance(100);
      const p = spot(exp);
      const id = exp.embodyPerson(p)!;
      exp.grantItems(id, { stone: 1, wood: 1 }, 'add');
      exp.seedRecipe('handaxe', [exp.agentIds[0]!]);
      exp.commandPerson(id, { kind: 'Dig', x: p.x + 1.5, y: p.y });
      exp.advance(3);
      exp.commandPerson(id, { kind: 'Place', x: p.x - 1.5, y: p.y, objectKind: 'wood' });
      exp.advance(3);
      exp.commandPerson(id, { kind: 'Place', x: p.x - 1.5, y: p.y, objectKind: 'stone' });
      exp.advance(3);
      exp.commandPerson(id, { kind: 'Dig' });
      exp.advance(1200);
      return exp;
    };
    const a = drive();
    const b = drive();
    expect(a.groundEdits()).toEqual(b.groundEdits());
    expect(a.groundEdits().length).toBeGreaterThanOrEqual(3);
    expect(fingerprintOf(a)).toBe(fingerprintOf(b));
  });
});
