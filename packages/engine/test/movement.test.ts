import { describe, expect, it } from 'vitest';
import { BLOCKED_TICKS_LIMIT, BODY_SPACING, Experiment, LAKE_CENTERS } from '../src/index.js';
import type { GahallianBody, Intent, SimEvent } from '../src/index.js';
import type { Transform2D } from '../src/core/Transform2D.js';
import type { GroundLayer } from '../src/world/GroundLayer.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * MOVEMENT ON THE RUN'S OWN GROUND (Milestone 6, `groundMovement`). Every body —
 * a being or the person's body — climbs at most one block, steps down at most
 * two, keeps `BODY_SPACING` from other living bodies, tries fixed turns when the
 * straight step is refused, and has its act refused 'blocked' when it stays
 * blocked. Blocks and pits are written straight into the run's ground layer as a
 * test device, except where a test says the body digs them itself.
 */

const CELL = 0.75;

/**
 * (h) With `groundMovement` off, a shared-ground run moves exactly as before.
 * EXPECTED_OFF was produced by running this drive against the unmodified engine
 * (`6654cad`), before the movement rule existed.
 */
const EXPECTED_OFF = '6f01865ceb31a8fe:256282';

function offDrive(): Experiment {
  const exp = new Experiment({ seed: 'move-off', agentCount: 20, sharedGround: true, groundCellSize: CELL, groundBlockHeight: CELL });
  exp.advance(120);
  const first = exp.agentIds[0]!;
  const at = exp.agentEntity(first)!.components['Transform2D'] as { x: number; y: number };
  const id = exp.embodyPerson({ x: at.x + 3, y: at.y })!;
  exp.grantItems(id, { stone: 3 });
  for (let i = 0; i < 3; i++) {
    exp.commandPerson(id, { kind: 'Dig', x: at.x + 4.5, y: at.y });
    exp.advance(1);
  }
  exp.commandPerson(id, { kind: 'Place', x: at.x + 3, y: at.y + 1.5, objectKind: 'stone' });
  exp.advance(1);
  exp.commandPerson(id, { kind: 'Place', x: at.x + 3, y: at.y + 1.5, objectKind: 'stone' });
  exp.advance(1);
  exp.commandPerson(id, { kind: 'MoveTo', x: at.x + 8, y: at.y + 6 });
  exp.advance(30);
  exp.commandPerson(id, { kind: 'MoveTo', x: at.x, y: at.y });
  exp.advance(1500);
  return exp;
}

function world(agentCount = 3, seed = 'move'): Experiment {
  return new Experiment({ seed, agentCount, sharedGround: true, groundMovement: true, groundCellSize: CELL, groundBlockHeight: CELL });
}

/** The run's ground layer, reached through the facade's private runtime on purpose (a test device). */
function layer(exp: Experiment): GroundLayer {
  return (exp as unknown as { rt: { ground: GroundLayer } }).rt.ground;
}

function pos(exp: Experiment, id: number): Transform2D {
  return exp.world.getEntity(id)!.components['Transform2D'] as Transform2D;
}

function body(exp: Experiment, id: number): GahallianBody {
  return exp.agentBody(id)!;
}

function cellOf(p: { x: number; y: number }): { x: number; y: number } {
  return { x: Math.floor(p.x / CELL), y: Math.floor(p.y / CELL) };
}

function centre(cx: number, cy: number): { x: number; y: number } {
  return { x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL };
}

function events(exp: Experiment): SimEvent[] {
  const seen: SimEvent[] = [];
  exp.bus.on((e) => seen.push(e));
  return seen;
}

/**
 * The middle of a cell on dry, flat ground: every cell within 12 of it has the
 * same natural block level, no deep water within 20 m. Scanned outward from the
 * plane's middle, so it is the same point every run. The beings are moved 300 m
 * away and held there, so only the bodies a test places are near.
 */
function flatSpot(exp: Experiment): { x: number; y: number } {
  const g = exp.geography;
  const L = layer(exp);
  for (let r = 0; r < g.span / 2; r += 5) {
    for (let a = 0; a < 16; a++) {
      const c = cellOf({ x: g.origin.x + r * Math.cos((a / 16) * Math.PI * 2), y: g.origin.y + r * Math.sin((a / 16) * Math.PI * 2) });
      const base = L.blockLevel(c.x, c.y);
      let ok = true;
      for (let dx = -12; dx <= 12 && ok; dx++) {
        for (let dy = -12; dy <= 12 && ok; dy++) {
          const m = centre(c.x + dx, c.y + dy);
          if (L.blockLevel(c.x + dx, c.y + dy) !== base || g.isDeepWater(m.x, m.y)) ok = false;
        }
      }
      for (let dx = -20; dx <= 20 && ok; dx += 4) for (let dy = -20; dy <= 20 && ok; dy += 4) if (g.isDeepWater(centre(c.x, c.y).x + dx, centre(c.x, c.y).y + dy)) ok = false;
      if (ok) {
        const p = centre(c.x, c.y);
        for (const b of exp.agentIds) {
          exp.relocate(b, p.x + 300, p.y);
          exp.body.setPlan(body(exp, b), [{ kind: 'Idle', durationTicks: 2000 }]);
        }
        return p;
      }
    }
  }
  throw new Error('no flat spot');
}

/** Raise (n > 0) or lower (n < 0) every cell of a rectangle by n blocks. */
function edit(L: GroundLayer, x0: number, x1: number, y0: number, y1: number, n: number): void {
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let i = 0; i < Math.abs(n); i++) {
        if (n > 0) L.place(x, y, 'stone');
        else L.dig(x, y, 'stone');
      }
    }
  }
}

/** Step one tick at a time until `done` or `limit` ticks; the cell the body stood in after each tick. */
function trace(exp: Experiment, id: number, limit: number, done: () => boolean = () => false): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = [];
  for (let i = 0; i < limit && !done(); i++) {
    exp.advance(1);
    cells.push(cellOf(pos(exp, id)));
  }
  return cells;
}

const near = (exp: Experiment, id: number, p: { x: number; y: number }, r = 1): boolean => Math.hypot(pos(exp, id).x - p.x, pos(exp, id).y - p.y) <= r;

describe('movement on the run’s own ground', () => {
  it('needs sharedGround', () => {
    expect(() => new Experiment({ seed: 'x', agentCount: 2, groundMovement: true })).toThrow('groundMovement requires sharedGround');
  });

  it('(a) a three-block wall stops a walker; it goes round a 3-cell wall; met head-on, a 5-cell wall ends the act “blocked”; (f) a being and the person’s body take the same steps', () => {
    const run = (who: 'person' | 'being', half: number) => {
      const exp = world();
      const p = flatSpot(exp);
      const own = cellOf(p);
      edit(layer(exp), own.x + 3, own.x + 3, own.y - half, own.y + half, 3); // a wall 2·half+1 cells long, three blocks high, across the way
      const seen = events(exp);
      const target = centre(own.x + 7, own.y);
      let id: number;
      if (who === 'person') {
        id = exp.embodyPerson(p)!;
        expect(exp.commandPerson(id, { kind: 'MoveTo', x: target.x, y: target.y })).toEqual({ accepted: true });
      } else {
        id = exp.agentIds[0]!;
        exp.relocate(id, p.x, p.y);
        exp.body.setPlan(body(exp, id), [{ kind: 'MoveTo', x: target.x, y: target.y } as Intent]); // the body edge a mind's plan ends at
      }
      const before = exp.body.movementCounts.sidesteps;
      const cells = trace(exp, id, 120, () => body(exp, id).planDone);
      const refusals = seen.filter((e) => e.type === 'IntentRejected' && e.actorId === id).map((e) => e.payload['reason']);
      const inWall = cells.some((c) => c.x === own.x + 3 && Math.abs(c.y - own.y) <= half);
      return { cells, inWall, refusals, arrived: near(exp, id, target), sidesteps: exp.body.movementCounts.sidesteps - before, own };
    };
    const short = run('person', 1);
    expect(short.inWall).toBe(false);
    expect(short.arrived).toBe(true);
    expect(short.refusals).toEqual([]);
    expect(short.sidesteps).toBeGreaterThan(0);
    expect(Math.max(...short.cells.map((c) => Math.abs(c.y - short.own.y)))).toBeGreaterThanOrEqual(2); // went past the wall's end
    // A being's mind hands it a new plan as soon as this one is done, so compare the walk itself.
    expect(run('being', 1).cells.slice(0, short.cells.length)).toEqual(short.cells);

    // The turns have no memory: at a longer wall the walker turns north, then the 45° turn back toward the target is
    // allowed again, and it shuffles along the wall's middle until its budget of blocked ticks runs out.
    const long = run('person', 2);
    expect(long.inWall).toBe(false);
    expect(long.arrived).toBe(false);
    expect(long.refusals).toEqual(['blocked']);
    expect(run('being', 2).cells.slice(0, long.cells.length)).toEqual(long.cells);
  });

  it('(b) climbs a two-block step, will not climb three; walks down a two-block drop, will not step off three', () => {
    // Up two blocks, and not up three: a raised floor east of the walker.
    for (const height of [2, 3]) {
      const exp = world();
      const p = flatSpot(exp);
      const own = cellOf(p);
      const L = layer(exp);
      edit(L, own.x + 2, own.x + 10, own.y - 4, own.y + 4, height);
      const id = exp.embodyPerson(p)!;
      const target = centre(own.x + 6, own.y);
      exp.commandPerson(id, { kind: 'MoveTo', x: target.x, y: target.y });
      const cells = trace(exp, id, 60, () => body(exp, id).planDone);
      if (height === 2) {
        expect(near(exp, id, target)).toBe(true);
        const at = cellOf(pos(exp, id));
        expect(L.blockLevel(at.x, at.y)).toBe(L.blockLevel(own.x, own.y) + 2);
      } else {
        expect(cells.some((c) => c.x >= own.x + 2 && Math.abs(c.y - own.y) <= 4)).toBe(false);
        expect(near(exp, id, target)).toBe(false);
      }
    }
    // Down two, and not down three: the walker stands on a 3 × 3 floor of that height.
    for (const height of [2, 3]) {
      const exp = world();
      const p = flatSpot(exp);
      const own = cellOf(p);
      const L = layer(exp);
      edit(L, own.x - 1, own.x + 1, own.y - 1, own.y + 1, height);
      const id = exp.embodyPerson(p)!;
      const target = centre(own.x + 6, own.y);
      exp.commandPerson(id, { kind: 'MoveTo', x: target.x, y: target.y });
      const cells = trace(exp, id, 60, () => body(exp, id).planDone);
      const offTheFloor = cells.some((c) => Math.abs(c.x - own.x) > 1 || Math.abs(c.y - own.y) > 1);
      if (height === 2) {
        expect(near(exp, id, target)).toBe(true);
      } else {
        expect(offTheFloor).toBe(false);
        expect(near(exp, id, target)).toBe(false);
      }
    }
  });

  it('(c) a body in a pit three blocks deep cannot walk out; after it digs a step beside it, it can', () => {
    const exp = world();
    const p = flatSpot(exp);
    const own = cellOf(p);
    const id = exp.embodyPerson(p)!;
    const seen = events(exp);
    for (let i = 0; i < 3; i++) {
      exp.commandPerson(id, { kind: 'Dig', x: p.x, y: p.y }); // its own cell, aimed
      exp.advance(1);
    }
    expect(layer(exp).level(own.x, own.y)).toBe(-3);
    const target = centre(own.x + 6, own.y);
    exp.commandPerson(id, { kind: 'MoveTo', x: target.x, y: target.y });
    const stuck = trace(exp, id, 40);
    expect(stuck.every((c) => c.x === own.x && c.y === own.y)).toBe(true);
    expect(seen.filter((e) => e.type === 'IntentRejected' && e.actorId === id).map((e) => e.payload['reason'])).toEqual(['blocked']);

    const east = centre(own.x + 1, own.y);
    exp.commandPerson(id, { kind: 'Dig', x: east.x, y: east.y }); // one block out of the cell east: a step at −1
    exp.advance(1);
    expect(layer(exp).level(own.x + 1, own.y)).toBe(-1);
    exp.commandPerson(id, { kind: 'MoveTo', x: target.x, y: target.y });
    trace(exp, id, 60, () => body(exp, id).planDone);
    expect(near(exp, id, target)).toBe(true);
  });

  it('(d) two bodies walking at each other do not pass through one another and both arrive; two made on one spot separate', () => {
    const exp = world();
    const p = flatSpot(exp);
    const a = exp.embodyPerson(p)!;
    const b = exp.embodyPerson({ x: p.x + 8, y: p.y })!;
    exp.commandPerson(a, { kind: 'MoveTo', x: p.x + 8, y: p.y });
    exp.commandPerson(b, { kind: 'MoveTo', x: p.x, y: p.y });
    let closest = Infinity;
    for (let i = 0; i < 60; i++) {
      exp.advance(1);
      closest = Math.min(closest, Math.hypot(pos(exp, a).x - pos(exp, b).x, pos(exp, a).y - pos(exp, b).y));
    }
    expect(closest).toBeGreaterThanOrEqual(BODY_SPACING);
    expect(near(exp, a, { x: p.x + 8, y: p.y })).toBe(true);
    expect(near(exp, b, p)).toBe(true);

    const exp2 = world();
    const q = flatSpot(exp2);
    const c = exp2.embodyPerson(q)!;
    const d = exp2.embodyPerson(q)!;
    exp2.commandPerson(c, { kind: 'MoveTo', x: q.x + 5, y: q.y });
    exp2.commandPerson(d, { kind: 'MoveTo', x: q.x - 5, y: q.y });
    exp2.advance(20);
    expect(near(exp2, c, { x: q.x + 5, y: q.y })).toBe(true);
    expect(near(exp2, d, { x: q.x - 5, y: q.y })).toBe(true);
  });

  it('(e) a walled-in body has its act refused “blocked” once, on the BLOCKED_TICKS_LIMIT-th tick', () => {
    const exp = world();
    const p = flatSpot(exp);
    const own = cellOf(p);
    edit(layer(exp), own.x - 1, own.x + 1, own.y - 1, own.y + 1, 3);
    edit(layer(exp), own.x, own.x, own.y, own.y, -3); // its own cell back to natural: a ring three blocks high around it
    const id = exp.embodyPerson(p)!;
    const seen = events(exp);
    const start = exp.tick;
    exp.commandPerson(id, { kind: 'MoveTo', x: p.x + 6, y: p.y });
    const cells = trace(exp, id, 3 * BLOCKED_TICKS_LIMIT);
    expect(cells.every((c) => c.x === own.x && c.y === own.y)).toBe(true);
    const refused = seen.filter((e) => e.type === 'IntentRejected' && e.actorId === id);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.payload).toEqual({ intentKind: 'MoveTo', reason: 'blocked' });
    expect(refused[0]!.tick).toBe(start + BLOCKED_TICKS_LIMIT - 1);
    expect(body(exp, id).planDone).toBe(true);
  });

  it('(i) deep water stops a walk as it always did: at the shoreline the act is done, with no turn and no refusal', () => {
    const [cx, cy, r] = LAKE_CENTERS[0]!;
    const start = { x: cx + r + 10, y: cy }; // on the lake's wetland edge, east of it
    const walk = (movement: boolean) => {
      const exp = new Experiment({ seed: 'move-shore', agentCount: 2, sharedGround: true, groundCellSize: CELL, groundBlockHeight: CELL, ...(movement ? { groundMovement: true } : {}) });
      for (const b of exp.agentIds) {
        exp.relocate(b, start.x + 300, start.y);
        exp.body.setPlan(body(exp, b), [{ kind: 'Idle', durationTicks: 2000 }]);
      }
      const id = exp.embodyPerson(start)!;
      const seen = events(exp);
      exp.commandPerson(id, { kind: 'MoveTo', x: cx, y: cy });
      const steps: { x: number; y: number }[] = [];
      for (let i = 0; i < 60 && !body(exp, id).planDone; i++) {
        exp.advance(1);
        steps.push({ ...pos(exp, id) });
      }
      const refusals = seen.filter((e) => e.type === 'IntentRejected' && e.actorId === id).length;
      return { steps, done: body(exp, id).planDone, refusals, sidesteps: exp.body.movementCounts.sidesteps };
    };
    const before = walk(false);
    const now = walk(true);
    expect(before.done).toBe(true);
    expect(now).toEqual({ ...before, sidesteps: 0 });
    expect(now.refusals).toBe(0);
  });

  it('(g) is deterministic: same seed and the same commands give the same fingerprint', () => {
    const drive = (): { fp: string; sidesteps: number; blocked: number } => {
      const exp = world(20, 'move-g');
      exp.advance(100);
      const at = pos(exp, exp.agentIds[0]!);
      const id = exp.embodyPerson({ x: at.x + 3, y: at.y })!;
      exp.grantItems(id, { stone: 12 });
      for (const dy of [-1.5, 0, 1.5, 3]) {
        for (let i = 0; i < 3; i++) {
          exp.commandPerson(id, { kind: 'Place', x: at.x + 4.5, y: at.y + dy, objectKind: 'stone' });
          exp.advance(1);
        }
      }
      exp.commandPerson(id, { kind: 'MoveTo', x: at.x + 9, y: at.y });
      exp.advance(1500);
      return { fp: fingerprintOf(exp), sidesteps: exp.body.movementCounts.sidesteps, blocked: exp.body.movementCounts.blockedSteps };
    };
    const a = drive();
    const b = drive();
    expect(a).toEqual(b);
    expect(a.sidesteps).toBeGreaterThan(0);
  });

  it('(h) option off: a shared-ground run moves as it did before the rule existed', () => {
    const fingerprint = fingerprintOf(offDrive());
    if (process.env['YGG_PRINT_MOVE_OFF']) console.log(JSON.stringify({ fingerprint }));
    expect(fingerprint).toBe(EXPECTED_OFF);
  });
});
