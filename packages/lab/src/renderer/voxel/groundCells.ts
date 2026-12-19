import type { GroundCellWire } from '../sim/protocol.js';
import type { VoxelGroundCell } from './seam.js';

/**
 * Bring the tab's kept copy of the run's ground up to a frame's report, and
 * return the cells the view must redraw. A full report (`all`) also returns,
 * as natural (dug 0, nothing placed), every kept cell it no longer lists.
 */
export function mergeGround(kept: Map<string, VoxelGroundCell>, cells: readonly GroundCellWire[], all: boolean): VoxelGroundCell[] {
  const changed: VoxelGroundCell[] = [];
  const listed = new Set<string>();
  for (const c of cells) {
    const key = `${c.x},${c.y}`;
    listed.add(key);
    const old = kept.get(key);
    if (old && old.dug === c.dug && old.placed.join() === c.placed.join()) continue;
    if (!old && c.dug === 0 && c.placed.length === 0) continue; // natural, and drawn natural already
    if (c.dug === 0 && c.placed.length === 0) kept.delete(key);
    else kept.set(key, { x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] });
    changed.push({ x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] });
  }
  if (all) {
    for (const [key, c] of kept) {
      if (listed.has(key)) continue;
      kept.delete(key);
      changed.push({ x: c.x, y: c.y, dug: 0, placed: [] });
    }
  }
  return changed;
}
