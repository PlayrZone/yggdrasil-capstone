import type { CreateVoxelView } from './seam.js';

/**
 * What `@gahalla/lab-voxel-view` resolves to when no Gahalla checkout sits
 * beside this repo (or `GAHALLA_CHECKOUT` points nowhere). The tab reads null
 * and says so; nothing pretends to draw.
 */
export const createLabVoxelView: CreateVoxelView | null = null;
