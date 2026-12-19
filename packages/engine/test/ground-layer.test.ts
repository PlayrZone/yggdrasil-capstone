import { describe, expect, it } from 'vitest';
import { GROUND_MAX_DEPTH, GROUND_MAX_HEIGHT, GroundLayer } from '../src/world/GroundLayer.js';

describe('GroundLayer — the run’s sparse ground edits', () => {
  it('maps points to cells of its own size, and cells back to their middles', () => {
    const g = new GroundLayer(0.75, 0.75);
    expect(g.cellOf(0, 0)).toEqual({ x: 0, y: 0 });
    expect(g.cellOf(0.74, 1.5)).toEqual({ x: 0, y: 2 });
    expect(g.cellOf(-0.1, 3)).toEqual({ x: -1, y: 4 });
    expect(g.centreOf(2, 3)).toEqual({ x: 1.875, y: 2.625 });
  });

  it('digging lowers a cell one block at a time and yields the natural material', () => {
    const g = new GroundLayer(1, 0.5, (x, y) => x + y);
    expect(g.dig(3, 4, 'stone')).toBe('stone');
    expect(g.dig(3, 4, 'stone')).toBe('stone');
    expect(g.level(3, 4)).toBe(-2);
    expect(g.surfaceAt(3.5, 4.5)).toBe(3.5 + 4.5 - 1); // natural height + 2 blocks of 0.5 m dug
    expect(g.surfaceAt(10.5, 4.5)).toBe(15); // an untouched cell is natural
    expect(g.edited()).toEqual([{ x: 3, y: 4, dug: 2, placed: [] }]);
  });

  it('placing stacks blocks on what is left; digging takes the top placed block back first, as its own material', () => {
    const g = new GroundLayer();
    g.dig(0, 0, 'stone');
    expect(g.place(0, 0, 'wood')).toBe(true); // into the hole
    expect(g.place(0, 0, 'clay')).toBe(true);
    expect(g.level(0, 0)).toBe(1);
    expect(g.edited()).toEqual([{ x: 0, y: 0, dug: 1, placed: ['wood', 'clay'] }]);
    expect(g.dig(0, 0, 'stone')).toBe('clay');
    expect(g.dig(0, 0, 'stone')).toBe('wood');
    expect(g.dig(0, 0, 'stone')).toBe('stone'); // then the natural ground again
    expect(g.level(0, 0)).toBe(-2);
  });

  it('refuses to dig below the floor or build above the ceiling, and changes nothing when it does', () => {
    const g = new GroundLayer();
    for (let i = 0; i < GROUND_MAX_DEPTH; i++) expect(g.dig(1, 1, 'clay')).toBe('clay');
    expect(g.dig(1, 1, 'clay')).toBeNull();
    expect(g.level(1, 1)).toBe(-GROUND_MAX_DEPTH);
    for (let i = 0; i < GROUND_MAX_HEIGHT; i++) expect(g.place(2, 2, 'stone')).toBe(true);
    expect(g.place(2, 2, 'stone')).toBe(false);
    expect(g.level(2, 2)).toBe(GROUND_MAX_HEIGHT);
    const cursor = g.cursor;
    g.dig(1, 1, 'clay');
    g.place(2, 2, 'stone');
    expect(g.changedSince(cursor).cells).toEqual([]);
  });

  it('reports changes since a cursor, including a cell restored to natural', () => {
    const g = new GroundLayer();
    g.dig(5, 5, 'stone');
    const { cursor } = g.changedSince(0);
    g.place(6, 5, 'wood');
    g.place(5, 5, 'stone'); // fills the hole back to level 0 (but with a placed block)
    g.dig(5, 5, 'stone'); // takes it back out: dug 1 again
    g.dig(6, 5, 'stone'); // the wood comes back; (6, 5) is natural again
    const since = g.changedSince(cursor);
    expect(since.cells).toEqual([
      { x: 5, y: 5, dug: 1, placed: [] },
      { x: 6, y: 5, dug: 0, placed: [] },
    ]);
    expect(since.cursor).toBe(g.cursor);
    expect(g.edited()).toEqual([{ x: 5, y: 5, dug: 1, placed: [] }]);
    expect(g.changedSince(since.cursor).cells).toEqual([]);
  });

  it('sees the edited cells within a radius, with their level and distance', () => {
    const g = new GroundLayer(2, 1);
    g.dig(0, 0, 'stone'); // middle (1, 1)
    g.place(10, 0, 'wood'); // middle (21, 1)
    expect(g.seenFrom(1, 4, 5)).toEqual([{ level: -1, distance: 3 }]);
    expect(g.seenFrom(11, 1, 10)).toEqual([
      { level: -1, distance: 10 },
      { level: 1, distance: 10 },
    ]);
  });

  it('rejects a cell or block size that is not a positive number', () => {
    expect(() => new GroundLayer(0)).toThrow();
    expect(() => new GroundLayer(1, Number.NaN)).toThrow();
  });
});
