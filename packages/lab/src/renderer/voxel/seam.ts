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
  /** Each node's entity id in the run, and its stock when the world was built (0 is drawn bare). */
  readonly ids: Int32Array;
  readonly stock: Uint16Array;
}

/** A resource node's stock changed in the run. */
export interface VoxelNodeStock {
  readonly id: number;
  readonly stock: number;
}

/** The person's body as the run reports it, run-plane coordinates. */
export interface VoxelPersonBody {
  readonly x: number;
  readonly y: number;
  readonly alive: boolean;
}

/** One animal from a run frame, in run-plane coordinates. */
export interface VoxelAnimal {
  readonly id: number;
  /** The run's kind name (deer, hare, boar, fish, wolf, bear, crocodile), or 'unknown'. */
  readonly kind: string;
  readonly x: number;
  readonly y: number;
}

/** One structure the run's beings built, from frames, in run-plane coordinates. */
export interface VoxelStructure {
  readonly id: number;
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
  /** Integer block coordinates in RUN space, z up: the same cube wherever the ground window is. */
  readonly block: { readonly x: number; readonly y: number; readonly z: number };
  /** The Gahalla voxel material id removed (break) or placed (place); `materialName` names it. */
  readonly material: number;
}

/** One block material the person holds (Gahalla voxel materials, not the run's items). */
export interface VoxelHeld {
  readonly material: number;
  readonly name: string;
  readonly count: number;
}

export type VoxelViewMode = 'ground' | 'overview';

/** What the view draws now. Positions are run coordinates (run units; metres in the ground view). */
export interface VoxelViewState {
  readonly mode: VoxelViewMode;
  readonly metresPerUnit: number;
  /** The piece of the run's plane the terrain covers. */
  readonly window: { readonly x0: number; readonly y0: number; readonly span: number };
  /** The ground window is rebuilt around its subject when the subject comes this close to its edge, metres. */
  readonly marginM: number;
  /** What the ground window is centred on: a being's id, the person, or null (overview, or nobody alive). */
  readonly subject: number | 'person' | null;
  readonly beings: { readonly inView: number; readonly total: number };
  readonly nodes: { readonly inView: number; readonly total: number };
  readonly animals: { readonly inView: number; readonly total: number };
  readonly structures: { readonly inView: number; readonly total: number };
  /** The light drawn, 0 night to 1 day, as last given by `setDaylight`. */
  readonly daylight: number;
  readonly windowBuilds: number;
  readonly lastWindowBuildMs: number | null;
  /** The person's body where the run last put it (run coordinates), or null when it has none in the run. */
  readonly person: { readonly x: number; readonly y: number } | null;
  /** How far from the body's eyes a block may be edited, metres (block edits are picture only). */
  readonly reachM: number;
}

export interface VoxelViewHandle {
  /** The view now showing (terrain id, scale and size change with the view). */
  readonly info: {
    readonly terrainId: string;
    readonly metresPerUnit: number;
    readonly sizeM: { readonly x: number; readonly y: number };
    readonly meshStyle: 'smooth' | 'blocky';
    /** Edge length of one block, metres (the engine's voxel size). */
    readonly blockM: number;
  };
  readonly state: VoxelViewState;
  /** Ground (true scale, default) or the whole world squeezed (look only; leaves the world). */
  setViewMode(mode: VoxelViewMode): void;
  /** The person's body where the run says it is, or null; the view draws it there and never moves it. */
  setPerson(person: VoxelPersonBody | null): void;
  readonly inWorld: boolean;
  /** A point `aheadM` from the body along the walk keys (forward = away from the camera, right = screen right), run coordinates; null without a body, in the overview, or with no key. */
  moveTarget(forward: number, right: number, aheadM: number): { x: number; y: number } | null;
  /** A resource node left-clicked while the person is in the run (its run id); returns an unsubscribe. */
  onNodeClick(listener: (id: number) => void): () => void;
  /** Stock changes from the run: a node at 0 is drawn as a bare stump block. */
  setNodeStock(updates: readonly VoxelNodeStock[]): void;
  /** Show words above a speaker's body (a being's id, or the person) for a few seconds, while that body is in view. */
  say(speaker: number | 'person', text: string): void;
  setBeings(list: readonly VoxelBeing[]): void;
  /** The run's resource nodes; replaces any earlier set. Read synchronously. */
  setResources(resources: VoxelResources): void;
  /** The run's animals this frame. */
  setAnimals(list: readonly VoxelAnimal[]): void;
  /** The run's structures so far; replaces any earlier list. Each is drawn as a small block shelter / wall / box at its position, inside the window. */
  setStructures(list: readonly VoxelStructure[]): void;
  /** Light and sky follow the frame's daylight (1 day, 0 night). */
  setDaylight(daylight: number): void;
  /** The run tick that edits made from now on are recorded at. */
  setTick(tick: number): void;
  /** The person's block materials (one unit per block removed, less one per block placed), in material order; only those held. */
  inventory(): readonly VoxelHeld[];
  /** What right-click places, or null until one is chosen; kept at zero (placing then does nothing). */
  readonly selectedMaterial: number | null;
  selectMaterial(material: number | null): void;
  materialName(material: number): string;
  /** The being the camera follows close up (ground view: the window's subject, else the first living being), or null. Clicking a label toggles it. */
  readonly followId: number | null;
  setFollow(id: number | null): void;
  /** Turn the camera around its target, radians. */
  rotateCamera(radians: number): void;
  /** Every edit since the world was built or last reset, oldest first. Left-click breaks, right-click places the selected material, on the canvas, in the ground view only. */
  editLog(): readonly VoxelBlockEdit[];
  /** Called after every edit and every reset; returns an unsubscribe. */
  onEditsChanged(listener: () => void): () => void;
  /** Clears the record (and so the person's inventory) and rebuilds the terrain, unedited. */
  resetWorld(): void;
  /** Draws one frame; sizes itself to the canvas's CSS box. */
  render(): void;
  dispose(): void;
}

export type CreateVoxelView = (canvas: HTMLCanvasElement, labels: HTMLElement) => VoxelViewHandle;
