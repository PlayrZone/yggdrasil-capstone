/**
 * The lab's side of the Gahalla voxel view, typed here so the lab never needs
 * Gahalla's sources to type-check.
 *
 * `@gahalla/lab-voxel-view` is ONE aliased module (see electron.vite.config.ts):
 * the sibling checkout's `packages/boot/src/lab/LabVoxelView.ts` when it is
 * present, `./gahallaAbsent.ts` when it is not. tsconfig.web.json always maps it
 * to the stub, so this interface is the contract — the Gahalla file is not
 * type-checked against it from this repo; a mismatch shows up at runtime.
 *
 * All three.js lives on the Gahalla side (three 0.184); nothing of it crosses
 * this seam, so the lab's own three 0.171 objects never mix with it.
 */

/** One being, in the RUN's plane coordinates (0..WORLD). */
export interface VoxelBeing {
  readonly id: number;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly alive: boolean;
  readonly status: string;
  /** The run says it is moving (walking or fleeing): the body plays walk, else idle. */
  readonly moving: boolean;
}

/** The run's resource nodes, as the worker sent them in `WorldMessage.resources` (run-plane coordinates). */
export interface VoxelResources {
  readonly kinds: readonly string[];
  readonly count: number;
  readonly pos: Float32Array;
  readonly kind: Uint8Array;
}

/** One animal from a run frame, in run-plane coordinates. */
export interface VoxelAnimal {
  readonly id: number;
  /** The run's kind name (deer, hare, boar, fish, wolf, bear, crocodile), or 'unknown'. */
  readonly kind: string;
  readonly x: number;
  readonly y: number;
}

/** One entry of the Gahalla world's edit record (in memory only). */
export interface VoxelBlockEdit {
  /** The lab run's tick when the edit was made. */
  readonly tick: number;
  /** Only the human can edit in this step. */
  readonly by: 'human';
  readonly action: 'break' | 'place';
  /** Integer block coordinates, z up. */
  readonly block: { readonly x: number; readonly y: number; readonly z: number };
}

export interface VoxelViewHandle {
  readonly info: {
    readonly terrainId: string;
    readonly metresPerUnit: number;
    readonly sizeM: { readonly x: number; readonly y: number };
    readonly meshStyle: 'smooth' | 'blocky';
    /** Edge length of one block, metres (the engine's voxel size). */
    readonly blockM: number;
  };
  setBeings(list: readonly VoxelBeing[]): void;
  /** The run's resource nodes; replaces any earlier set. Read synchronously. */
  setResources(resources: VoxelResources): void;
  /** The run's animals this frame. */
  setAnimals(list: readonly VoxelAnimal[]): void;
  /** The run tick that edits made from now on are recorded at. */
  setTick(tick: number): void;
  /** The being the camera follows close up, or null while it frames everyone. Clicking a label toggles it. */
  readonly followId: number | null;
  setFollow(id: number | null): void;
  /** Turn the camera around its target, radians. */
  rotateCamera(radians: number): void;
  /** Every edit since the world was built or last reset, oldest first. Left-click breaks, right-click places, on the canvas. */
  editLog(): readonly VoxelBlockEdit[];
  /** Called after every edit and every reset; returns an unsubscribe. */
  onEditsChanged(listener: () => void): () => void;
  /** Clears the record and rebuilds the terrain, unedited. */
  resetWorld(): void;
  /** Draws one frame; sizes itself to the canvas's CSS box. */
  render(): void;
  dispose(): void;
}

export type CreateVoxelView = (canvas: HTMLCanvasElement, labels: HTMLElement) => VoxelViewHandle;
