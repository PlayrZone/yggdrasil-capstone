import { describe, expect, it } from 'vitest';
import { Experiment, HostedRun } from '../src/index.js';
import type { HostedBeing, PhysicalHost } from '../src/index.js';
import { fingerprintOf } from './fingerprint.js';

/** An analytic heightfield: rolling hills, metres. */
const hills: PhysicalHost = {
  id: 'analytic-hills',
  surfaceHeight: (x, y) => 10 + 4 * Math.sin(x / 50) + 3 * Math.cos(y / 70),
};

const SEED = 'host-bridge';
const byId = (snap: HostedBeing[]) => new Map(snap.map((b) => [b.id, b]));

describe.each([2, 24])('HostedRun with %i beings — a host supplies the ground and owns the clock', (agents) => {
  const hosted = (mapping?: { originX: number; originY: number; scale: number }) =>
    new HostedRun(new Experiment({ seed: SEED, agentCount: agents }), hills, mapping);

  it('places every being on the host surface, ids ascending', () => {
    const h = hosted();
    for (const n of [0, 150, 450]) {
      h.step(n);
      const snap = h.snapshot();
      expect(snap.length).toBeGreaterThanOrEqual(agents);
      for (const b of snap) expect(b.z).toBe(hills.surfaceHeight(b.x, b.y));
      const ids = snap.map((b) => b.id);
      expect(ids).toEqual([...ids].sort((a, b) => a - b));
    }
  });

  it('is a pure reader: stepping through it equals advance on a twin', () => {
    const direct = new Experiment({ seed: SEED, agentCount: agents });
    direct.advance(600);
    const h = hosted();
    for (const n of [17, 383, 200]) {
      h.step(n);
      h.snapshot();
    }
    expect(h.tick).toBe(600);
    expect(fingerprintOf(h.run)).toBe(fingerprintOf(direct));
  });

  it('every founder moves between snapshots (matched by id)', () => {
    const h = hosted();
    const before = h.snapshot();
    h.step(400);
    const after = byId(h.snapshot());
    for (const b of before) {
      const a = after.get(b.id)!;
      expect(a).toBeDefined();
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0);
    }
  });

  it('applies the origin/scale mapping', () => {
    const plain = hosted();
    const mapped = hosted({ originX: 1000, originY: -250, scale: 0.5 });
    plain.step(100);
    mapped.step(100);
    const b = byId(mapped.snapshot());
    for (const a of plain.snapshot()) {
      const m = b.get(a.id)!;
      expect(m.x).toBe(1000 + 0.5 * a.x);
      expect(m.y).toBe(-250 + 0.5 * a.y);
      expect(m.z).toBe(hills.surfaceHeight(m.x, m.y));
    }
  });

  it('calls no language model', () => {
    expect(hosted().run.backendLabel).toBe('reflex');
  });
});
