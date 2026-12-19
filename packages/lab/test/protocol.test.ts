import { describe, expect, it } from 'vitest';
import {
  ACT_COUNT,
  ACT_DANGER,
  ACT_IDLE,
  ACT_RESTING,
  ACT_SOCIAL,
  ACT_WALKING,
  allocFrameArrays,
  beingCapacity,
  COND_HURT,
  COND_SICK,
  COND_STARVING,
  frameBuffers,
  GOAL_NONE,
  goalWord,
  isDetached,
  KIND_UNKNOWN,
  KindCodec,
  PROTOCOL_VERSION,
  resourceBuffers,
  STAGE_ADULT,
  STAGE_CHILD,
  STAGE_ELDER,
  wildlifeCapacity,
} from '../src/renderer/sim/protocol.js';
import { mergeGround } from '../src/renderer/voxel/groundCells.js';
import type { VoxelGroundCell } from '../src/renderer/voxel/seam.js';

describe('protocol', () => {
  it('is versioned', () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true);
    expect(PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it('keeps the quiet acts first, so a default-zero lane draws no badge', () => {
    expect(ACT_IDLE).toBe(0);
    expect(ACT_WALKING).toBe(1);
    expect(ACT_COUNT).toBeGreaterThan(ACT_SOCIAL);
    expect(new Set([ACT_IDLE, ACT_WALKING, ACT_RESTING, ACT_DANGER, ACT_SOCIAL]).size).toBe(5);
  });

  it('gives every condition its own bit, so a being can be more than one thing', () => {
    expect(COND_SICK | COND_STARVING | COND_HURT).toBe(7);
    expect(COND_SICK & COND_STARVING).toBe(0);
  });

  it('orders the life stages youngest first', () => {
    expect([STAGE_CHILD, STAGE_ADULT, STAGE_ELDER]).toEqual([0, 1, 2]);
  });
});

describe('frame arrays', () => {
  it('sizes every lane for the requested capacity', () => {
    const a = allocFrameArrays(10, 4);
    expect(beingCapacity(a)).toBe(10);
    expect(wildlifeCapacity(a)).toBe(4);
    expect(a.pos.length).toBe(20);
    expect(a.heading.length).toBe(10);
    expect(a.act.length).toBe(10);
    expect(a.cond.length).toBe(10);
    expect(a.stage.length).toBe(10);
    expect(a.hunger.length).toBe(10);
    expect(a.rest.length).toBe(10);
    expect(a.goal.length).toBe(10);
    expect(a.planAt.length).toBe(10);
    expect(a.planOf.length).toBe(10);
    expect(a.wildPos.length).toBe(8);
    expect(a.wildKind.length).toBe(4);
  });

  it('starts every being with NO goal rather than with the first one', () => {
    // Zero is a real intent (`move to`). A lane left at zero would say every
    // being in a fresh buffer is walking somewhere.
    const a = allocFrameArrays(4, 1);
    expect([...a.goal]).toEqual([GOAL_NONE, GOAL_NONE, GOAL_NONE, GOAL_NONE]);
    expect(goalWord(a.goal[0]!)).toBeNull();
  });

  it('never allocates a zero-length lane (a detached array must be distinguishable)', () => {
    const a = allocFrameArrays(0, 0);
    expect(beingCapacity(a)).toBe(1);
    expect(wildlifeCapacity(a)).toBe(1);
    expect(isDetached(a)).toBe(false);
  });

  it('lists exactly the buffers to transfer, each one distinct', () => {
    const a = allocFrameArrays(3, 3);
    const buffers = frameBuffers(a);
    expect(buffers).toHaveLength(14);
    expect(new Set(buffers).size).toBe(14);
  });

  it('reports detachment once the buffers are gone', () => {
    const a = allocFrameArrays(3, 3);
    // structuredClone with a transfer list neuters the originals, exactly as
    // postMessage does — this is the state the worker's pool must reject.
    structuredClone(a, { transfer: frameBuffers(a) });
    expect(isDetached(a)).toBe(true);
  });

  it('survives a transfer round trip with its contents intact', () => {
    const a = allocFrameArrays(2, 1);
    a.ids[0] = 42;
    a.pos[0] = 1.5;
    a.act[1] = ACT_RESTING;
    a.cond[1] = COND_SICK | COND_STARVING;
    a.stage[1] = STAGE_ELDER;
    a.hunger[1] = 92;
    a.goal[1] = 3;
    a.planAt[1] = 2;
    a.planOf[1] = 4;
    const there = structuredClone(a, { transfer: frameBuffers(a) });
    expect(there.ids[0]).toBe(42);
    expect(there.pos[0]).toBeCloseTo(1.5);
    expect(there.act[1]).toBe(ACT_RESTING);
    expect(there.cond[1]).toBe(COND_SICK | COND_STARVING);
    expect(there.stage[1]).toBe(STAGE_ELDER);
    expect(there.hunger[1]).toBe(92);
    expect(goalWord(there.goal[1]!)).toBe('eat');
    expect([there.planAt[1], there.planOf[1]]).toEqual([2, 4]);
    const back = structuredClone(there, { transfer: frameBuffers(there) });
    expect(back.ids[0]).toBe(42);
    expect(isDetached(there)).toBe(true);
  });

  it('lists the resource buffers to transfer', () => {
    const payload = { kinds: ['berryBush'], count: 1, pos: new Float32Array(2), kind: new Uint8Array(1), ids: new Int32Array(1), stock: new Uint16Array(1) };
    expect(new Set(resourceBuffers(payload)).size).toBe(4);
  });
});

describe('KindCodec', () => {
  it('assigns stable codes and reports each name exactly once', () => {
    const codec = new KindCodec();
    expect(codec.codeOf('deer')).toBe(0);
    expect(codec.codeOf('wolf')).toBe(1);
    expect(codec.codeOf('deer')).toBe(0);
    expect(codec.drain()).toEqual(['deer', 'wolf']);
    expect(codec.drain()).toEqual([]);
    expect(codec.codeOf('bear')).toBe(2);
    expect(codec.drain()).toEqual(['bear']);
  });

  it('names() is the code table, in code order', () => {
    const codec = new KindCodec();
    for (const k of ['a', 'b', 'c']) codec.codeOf(k);
    const names = codec.names();
    expect(names).toEqual(['a', 'b', 'c']);
    expect(names[codec.codeOf('b')]).toBe('b');
  });

  it('buckets kinds beyond a Uint8 instead of aliasing a real one', () => {
    const codec = new KindCodec();
    for (let i = 0; i < 255; i++) codec.codeOf(`kind${i}`);
    expect(codec.size).toBe(255);
    expect(codec.codeOf('one-too-many')).toBe(KIND_UNKNOWN);
    expect(codec.codeOf('kind0')).toBe(0);
  });
});

describe('ground cells from frames (the voxel tab’s kept copy)', () => {
  it('redraws only what changed; a full report also restores cells it no longer lists', () => {
    const kept = new Map<string, VoxelGroundCell>();
    const a = { x: 1, y: 2, dug: 1, placed: [] };
    const b = { x: 3, y: 2, dug: 0, placed: ['wood'] };
    expect(mergeGround(kept, [a, b], true)).toEqual([a, b]);
    expect(mergeGround(kept, [a, b], true)).toEqual([]); // the same full report again: nothing to redraw
    expect(mergeGround(kept, [{ ...a, dug: 2 }], false)).toEqual([{ ...a, dug: 2 }]);
    expect(mergeGround(kept, [{ x: 9, y: 9, dug: 0, placed: [] }], false)).toEqual([]); // natural and never kept
    // A full report without b (it was dug back to natural while frames were off): b comes back as natural.
    expect(mergeGround(kept, [{ ...a, dug: 2 }], true)).toEqual([{ x: 3, y: 2, dug: 0, placed: [] }]);
    expect([...kept.values()]).toEqual([{ ...a, dug: 2 }]);
    expect(mergeGround(kept, [{ ...a, dug: 0 }], false)).toEqual([{ ...a, dug: 0 }]);
    expect(kept.size).toBe(0);
  });
});
