/**
 * THE RUN'S OWN GROUND EDITS (Milestone 6, `ExperimentOptions.sharedGround`).
 *
 * The run's ground is its geography (`heightAt`) plus this sparse layer: a
 * square grid of cells `cellSize` metres across, and per cell how many blocks
 * of `blockHeight` metres were dug out of it and which blocks were placed on
 * what is left (bottom first, each named by the run item it was made from).
 * A host that draws blocks makes both sizes its own block size, so one cell is
 * one drawn column.
 *
 * Placed blocks sit on the bottom of whatever hole there is, so a cell's
 * surface is the natural height plus (placed − dug) blocks. Digging a cell
 * with placed blocks takes the top one back first.
 *
 * Pure bookkeeping: it knows nothing of bodies, ranges or events (the body
 * decides those). Deterministic: cells are kept in the order first edited.
 */

/** How many blocks a cell may be dug below its natural surface (the floor). */
export const GROUND_MAX_DEPTH = 8;
/** How many blocks a cell's surface may stand above its natural surface (the ceiling). */
export const GROUND_MAX_HEIGHT = 8;

/** One edited cell, as hosts read it. `x`, `y` are cell indices: the cell spans [x, x + 1) × cellSize. */
export interface GroundCell {
  readonly x: number;
  readonly y: number;
  /** Blocks dug out below the natural surface. */
  readonly dug: number;
  /** Blocks placed on what is left, bottom first, each the run item it was made from. */
  readonly placed: readonly string[];
}

interface Cell {
  readonly x: number;
  readonly y: number;
  dug: number;
  placed: string[];
  /** The layer's change counter when this cell last changed. */
  version: number;
}

export class GroundLayer {
  private readonly cells = new Map<string, Cell>();
  private changes = 0;

  constructor(
    readonly cellSize = 1,
    readonly blockHeight = 1,
    private readonly naturalHeight: (x: number, y: number) => number = () => 0,
  ) {
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) throw new Error(`ground cell size must be a positive number, got ${cellSize}`);
    if (!(blockHeight > 0) || !Number.isFinite(blockHeight)) throw new Error(`ground block height must be a positive number, got ${blockHeight}`);
  }

  /** The cell a point of the plane falls in. */
  cellOf(x: number, y: number): { x: number; y: number } {
    return { x: Math.floor(x / this.cellSize), y: Math.floor(y / this.cellSize) };
  }

  /** The middle of a cell, plane coordinates. */
  centreOf(cx: number, cy: number): { x: number; y: number } {
    return { x: (cx + 0.5) * this.cellSize, y: (cy + 0.5) * this.cellSize };
  }

  /** The cell's surface relative to its natural surface, in blocks (negative: dug lower). */
  level(cx: number, cy: number): number {
    const c = this.cells.get(key(cx, cy));
    return c ? c.placed.length - c.dug : 0;
  }

  /**
   * A cell's ground in whole blocks, for comparing two cells: the natural height
   * at the cell's middle in blocks, rounded down, plus the cell's edits. This is
   * `floor(surfaceAt(middle) / blockHeight)` with the edits added as whole numbers.
   */
  blockLevel(cx: number, cy: number): number {
    const m = this.centreOf(cx, cy);
    return Math.floor(this.naturalHeight(m.x, m.y) / this.blockHeight) + this.level(cx, cy);
  }

  /** The ground's height at a point: natural height plus the edits of its cell. */
  surfaceAt(x: number, y: number): number {
    const c = this.cellOf(x, y);
    return this.naturalHeight(x, y) + this.level(c.x, c.y) * this.blockHeight;
  }

  /**
   * Take one block out of a cell: the top placed block if there is one (its
   * material comes back), else one block of the natural ground, which yields
   * `natural`. Null, and nothing changes, at the floor.
   */
  dig(cx: number, cy: number, natural: string): string | null {
    const c = this.cells.get(key(cx, cy));
    if (c && c.placed.length > 0) {
      const taken = c.placed.pop()!;
      c.version = ++this.changes;
      return taken;
    }
    if ((c?.dug ?? 0) >= GROUND_MAX_DEPTH) return null;
    const cell = c ?? this.open(cx, cy);
    cell.dug++;
    cell.version = ++this.changes;
    return natural;
  }

  /** Put one block of `material` on a cell. False, and nothing changes, at the ceiling. */
  place(cx: number, cy: number, material: string): boolean {
    if (this.level(cx, cy) >= GROUND_MAX_HEIGHT) return false;
    const cell = this.cells.get(key(cx, cy)) ?? this.open(cx, cy);
    cell.placed.push(material);
    cell.version = ++this.changes;
    return true;
  }

  /** Every cell that differs from the natural ground now, in the order first edited. */
  edited(): GroundCell[] {
    const out: GroundCell[] = [];
    for (const c of this.cells.values()) if (c.dug > 0 || c.placed.length > 0) out.push(view(c));
    return out;
  }

  /** The change counter now: pass it to `changedSince` to read only what changes after this. */
  get cursor(): number {
    return this.changes;
  }

  /** Every cell changed after `cursor` (including cells now back to natural: dug 0, nothing placed), and the new cursor. */
  changedSince(cursor: number): { cursor: number; cells: GroundCell[] } {
    const cells: GroundCell[] = [];
    for (const c of this.cells.values()) if (c.version > cursor) cells.push(view(c));
    return { cursor: this.changes, cells };
  }

  /** The edited cells whose middle is within `radius` of (x, y): each one's level and its distance. */
  seenFrom(x: number, y: number, radius: number): { level: number; distance: number }[] {
    const out: { level: number; distance: number }[] = [];
    for (const c of this.cells.values()) {
      if (c.dug === 0 && c.placed.length === 0) continue;
      const m = this.centreOf(c.x, c.y);
      const distance = Math.hypot(m.x - x, m.y - y);
      if (distance <= radius) out.push({ level: c.placed.length - c.dug, distance });
    }
    return out;
  }

  private open(cx: number, cy: number): Cell {
    const cell: Cell = { x: cx, y: cy, dug: 0, placed: [], version: 0 };
    this.cells.set(key(cx, cy), cell);
    return cell;
  }
}

function key(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

function view(c: Cell): GroundCell {
  return { x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] };
}
