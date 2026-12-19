import type { CreateVoxelView } from './seam.js';

/**
 * What `@gahalla/lab-voxel-view` resolves to when no Gahalla checkout sits
 * beside this repo (or `GAHALLA_CHECKOUT` points nowhere). The tab reads null
 * and says so; nothing pretends to draw.
 */
export const createLabVoxelView: CreateVoxelView | null = null;

/** No block view, so no block size to match: runs use the engine's default ground cell. */
export const labGroundBlockM: number | null = null;
