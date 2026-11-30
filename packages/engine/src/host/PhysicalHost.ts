/**
 * The minimum a physical world supplies to a Yggdrasil run today: the ground
 * under a point, in metres. A host is anything that can answer that — a voxel
 * engine, a heightmap, an analytic function in a test. Nothing here renders,
 * touches the DOM, or knows which engine is on the other side.
 */
export interface PhysicalHost {
  /** Stable name for the world this host stands for (e.g. a terrain seed). */
  readonly id: string;
  /** Height of the walkable surface at host coordinates (x, y), in metres. */
  surfaceHeight(x: number, y: number): number;
}
