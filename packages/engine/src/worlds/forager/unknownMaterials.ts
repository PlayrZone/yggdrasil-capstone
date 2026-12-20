import { defineWorld } from '../../contract/adapter.js';
import type { WorldAdapter } from '../../contract/adapter.js';
import type { KindSchema } from '../../contract/actions.js';
import type { World } from '../../core/World.js';
import { createResourceNode } from '../../body/ResourceNodeSystem.js';
import { hashSeed, mulberry32 } from '../../body/prng.js';
import type { WorldGeography } from '../../world/geography.js';
import type { Region } from '../../world/regions.js';
import type { ForagerEdges } from './adapter.js';
import type { ObjectKind, ResourceNodeKind } from './types.js';

/**
 * UNKNOWN MATERIALS (Milestone 6, M02 foundation; `ExperimentOptions.unknownMaterials`).
 *
 * A run with the option gains six materials that exist nowhere else. Their names
 * are pronounceable nonsense drawn from the option's own seed; what eating each
 * one does is a per-run table drawn from the same seed. The table is the world's
 * secret: the body reads it when something is eaten (`YggdrasilSystem`), the
 * researcher's discovery report reads it, and nothing else does. The adapter
 * declares only the names, tagged `object` (the material) and `source` (where it
 * is gathered), like any plain stuff.
 *
 * FIXED by this file: how many materials (6), the multiset of effects below,
 * how many nodes of each per dry region (3, so 21), their stock (6) and regrowth (one
 * unit every 600 ticks, all year). RANDOM, from the option's seed: the six names,
 * which material gets which effect, and where each node stands.
 */

export const UNKNOWN_MATERIAL_COUNT = 6;
/** Nodes of each material placed in each of the world's seven dry regions. */
export const UNKNOWN_NODES_PER_REGION = 3;
export const UNKNOWN_NODE_STOCK = 6;
/** One unit comes back every this many ticks, in every season. */
export const UNKNOWN_NODE_REGROW_TICKS = 600;
/** The seed travels inside the run's adapter id, so it is held to plain characters. */
export const UNKNOWN_SEED_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** What eating one unit does — only effects the body already has: hunger relief, and sickness for a time. */
export interface EatEffect {
  readonly hungerRelief: number;
  /** 0 = it does not sicken. */
  readonly sickTicks: number;
}

/**
 * THE FIXED MULTISET: two that nourish (a full meal, as a berry, and a smaller
 * one), two that sicken (a mild one with a mouthful of relief, as a red mushroom,
 * and a longer one with none), and two that do nothing at all. The seed decides
 * which name gets which row.
 */
export const UNKNOWN_EFFECTS: readonly EatEffect[] = [
  { hungerRelief: 55, sickTicks: 0 },
  { hungerRelief: 25, sickTicks: 0 },
  { hungerRelief: 8, sickTicks: 300 },
  { hungerRelief: 0, sickTicks: 600 },
  { hungerRelief: 0, sickTicks: 0 },
  { hungerRelief: 0, sickTicks: 0 },
];

export interface UnknownMaterial {
  /** The material's name: what is carried and eaten. */
  readonly name: string;
  /** The name of the node it is gathered from: `${name}Source`, as `waterSource` is. */
  readonly source: string;
  readonly effect: EatEffect;
}

const CONSONANTS = 'bdfgklmnprstvz';
const VOWELS = 'aeiou';
/**
 * Spellings a name may not contain, because they would hint at an effect or are
 * food words. Hand-written and short; a name that contains one is redrawn.
 */
const HINTS = ['safe', 'bane', 'bile', 'dose', 'vile', 'pure', 'rot', 'nut', 'bad', 'fed', 'mal', 'bene', 'mana', 'sate', 'banana', 'potato', 'tomato', 'salami', 'gelato'];

/** Every word a world already uses for a kind, an act, an event, a drive or a context feature, lower-cased. */
export function takenWords(adapter: WorldAdapter): Set<string> {
  const words = new Set<string>();
  for (const k of adapter.kinds) words.add(k.id.toLowerCase());
  for (const a of adapter.actions) words.add(a.id.toLowerCase());
  for (const e of adapter.events) words.add(e.id.toLowerCase());
  for (const d of adapter.drives) {
    words.add(d.id.toLowerCase());
    if (d.promptLabel) words.add(d.promptLabel.toLowerCase());
  }
  for (const c of adapter.context) words.add(c.id.toLowerCase());
  return words;
}

/** Three consonant-vowel syllables, e.g. `kovami`. */
function drawName(rng: () => number): string {
  let name = '';
  for (let s = 0; s < 3; s++) {
    name += CONSONANTS[Math.floor(rng() * CONSONANTS.length)]! + VOWELS[Math.floor(rng() * VOWELS.length)]!;
  }
  return name;
}

/**
 * The run's unknown materials and their hidden table: a pure function of the
 * option's seed and of the base world's words (which it must not collide with).
 */
export class UnknownMaterials {
  readonly materials: readonly UnknownMaterial[];
  private readonly byName = new Map<string, UnknownMaterial>();
  private readonly bySource = new Map<string, UnknownMaterial>();

  constructor(
    readonly seed: string,
    base: WorldAdapter,
  ) {
    if (!UNKNOWN_SEED_PATTERN.test(seed)) throw new Error('unknownMaterials.seed must be 1-32 letters, digits, - or _');
    const taken = takenWords(base);
    const rng = mulberry32(hashSeed(`${seed}:unknown-materials`));
    const names: string[] = [];
    while (names.length < UNKNOWN_MATERIAL_COUNT) {
      const name = drawName(rng);
      if (taken.has(name) || taken.has(`${name}source`) || names.includes(name)) continue;
      if (HINTS.some((h) => name.includes(h))) continue;
      names.push(name);
    }
    // Fisher-Yates over the effect rows: which name gets which effect.
    const order = UNKNOWN_EFFECTS.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    this.materials = names.map((name, i) => Object.freeze({ name, source: `${name}Source`, effect: UNKNOWN_EFFECTS[order[i]!]! }));
    for (const m of this.materials) {
      this.byName.set(m.name, m);
      this.bySource.set(m.source, m);
    }
  }

  /** What eating this kind does, or undefined when it is not one of the unknown materials. */
  effectOf(kind: string): EatEffect | undefined {
    return this.byName.get(kind)?.effect;
  }

  /** What gathering from this node gives, or undefined when it is not an unknown material's node. */
  yieldOf(nodeKind: string): ObjectKind | undefined {
    // The names are not in this world's `ObjectKind` union; the body carries them as it carries any kind.
    return this.bySource.get(nodeKind)?.name as ObjectKind | undefined;
  }

  /** The material whose name or node name this is. */
  materialOf(kind: string): UnknownMaterial | undefined {
    return this.byName.get(kind) ?? this.bySource.get(kind);
  }
}

/** The adapter id of a run with unknown materials: the base id, then the seed. */
export function unknownWorldId(baseId: string, seed: string): string {
  return `${baseId}+unknown:${seed}`;
}

/** The base id and seed in an id made by `unknownWorldId`, or null when it is not one or the seed is not legal. */
export function parseUnknownWorldId(id: string): { baseId: string; seed: string } | null {
  const at = id.lastIndexOf('+unknown:');
  if (at <= 0) return null;
  const seed = id.slice(at + '+unknown:'.length);
  return UNKNOWN_SEED_PATTERN.test(seed) ? { baseId: id.slice(0, at), seed } : null;
}

/**
 * The same world with the unknown materials' NAMES declared, so a mind can be
 * shown them, eat them and form beliefs about them. Names only: the table is
 * not reachable from what this returns.
 */
export function withUnknownMaterials(edges: ForagerEdges, unknown: UnknownMaterials): ForagerEdges {
  const { eventById, actionById, kindById, ...spec } = edges.adapter;
  const extra: KindSchema[] = [
    ...unknown.materials.map((m): KindSchema => ({ id: m.name, tags: ['object'] })),
    ...unknown.materials.map((m): KindSchema => ({ id: m.source, tags: ['source'] })),
  ];
  const adapter = defineWorld({ ...spec, id: unknownWorldId(spec.id, unknown.seed), kinds: [...spec.kinds, ...extra] });
  return Object.freeze({ ...edges, adapter });
}

/** The edges a run with these settings composes its prompts from — for a host that must name the world before the run exists. */
export function unknownMaterialsEdges(base: ForagerEdges, seed: string): ForagerEdges {
  return withUnknownMaterials(base, new UnknownMaterials(seed, base.adapter));
}

/** The classic world's regions with dry ground. `lake` is left out: every point of it is deep water. */
const REGIONS: readonly Region[] = ['coast', 'river', 'wetland', 'forest', 'mountain', 'hills', 'plains'];

/**
 * Put the nodes in the world: for each material in turn, `UNKNOWN_NODES_PER_REGION`
 * in each of the seven dry regions (21 per material), at points drawn from the
 * option's seed (never in deep water).
 * Every material gets the same treatment, so where a node stands says nothing
 * about what it does. Returns how many were placed.
 */
export function placeUnknownNodes(world: World, unknown: UnknownMaterials, geography: WorldGeography): number {
  const rng = mulberry32(hashSeed(`${unknown.seed}:unknown-placement`));
  const span = geography.span;
  let placed = 0;
  for (const m of unknown.materials) {
    for (const region of REGIONS) {
      let here = 0;
      for (let attempts = 0; here < UNKNOWN_NODES_PER_REGION && attempts < UNKNOWN_NODES_PER_REGION * 400; attempts++) {
        const x = 8 + rng() * (span - 16);
        const y = 8 + rng() * (span - 16);
        if (geography.regionAt(x, y) !== region || geography.isDeepWater(x, y)) continue;
        const node = createResourceNode(m.source as ResourceNodeKind, UNKNOWN_NODE_STOCK, UNKNOWN_NODE_REGROW_TICKS);
        world.createEntity({ Transform2D: { x, y }, ResourceNode: node }, { static: true });
        here++;
        placed++;
      }
    }
  }
  return placed;
}
