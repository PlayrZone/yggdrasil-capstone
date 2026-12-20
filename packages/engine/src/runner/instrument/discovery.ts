import type { KnowledgeRule, KnowledgeStatus, MemoryOrigin, SimEvent } from '../../contract/types.js';
import { classifyRuleTruth } from '../../analysis/groundTruth.js';
import type { RuleTruth } from '../../analysis/groundTruth.js';
import type { EatEffect, UnknownMaterial, UnknownMaterials } from '../../worlds/forager/unknownMaterials.js';
import type { RuntimeView } from '../RuntimeView.js';

/**
 * THE RESEARCHER'S DISCOVERY REPORT (`Experiment.discoveryReport`). Read only, a
 * host instrument: nothing here is fed back into the run. It holds the hidden
 * table, so a host must not show it to anyone it should be hidden from, and must
 * never hand it to a mind.
 */

interface Tally {
  gathered: number;
  eaten: number;
  /** Times a BecameSick came from eating it (same body, same tick). */
  sickened: number;
  /** Sum of the hunger changes its eating brought (negative = relief). */
  hungerChange: number;
}

/** Counts, per body and unknown material, from the run's own events. A bus listener; it only reads. */
export class DiscoveryTally {
  readonly counts = new Map<number, Map<string, Tally>>();
  /** The unknown material a body last ate, and when. */
  private readonly lastAte = new Map<number, { kind: string; tick: number }>();

  constructor(private readonly unknown: UnknownMaterials) {}

  private row(actor: number, kind: string): Tally {
    let byKind = this.counts.get(actor);
    if (!byKind) this.counts.set(actor, (byKind = new Map()));
    let t = byKind.get(kind);
    if (!t) byKind.set(kind, (t = { gathered: 0, eaten: 0, sickened: 0, hungerChange: 0 }));
    return t;
  }

  observe(e: SimEvent): void {
    const kind = typeof e.payload['objectKind'] === 'string' ? (e.payload['objectKind'] as string) : undefined;
    if (e.type === 'GatherSucceeded' && kind && this.unknown.effectOf(kind)) {
      this.row(e.actorId, kind).gathered++;
    } else if (e.type === 'AteFood' && kind && this.unknown.effectOf(kind)) {
      const t = this.row(e.actorId, kind);
      t.eaten++;
      const deltas = e.payload['needDeltas'] as { hunger?: number } | undefined;
      t.hungerChange += deltas?.hunger ?? 0;
      this.lastAte.set(e.actorId, { kind, tick: e.tick });
    } else if (e.type === 'BecameSick') {
      const last = this.lastAte.get(e.actorId);
      if (last && last.tick === e.tick) this.row(e.actorId, last.kind).sickened++;
    }
  }
}

export interface DiscoveryRule {
  readonly ruleKey: string;
  readonly statement: string;
  readonly status: KnowledgeStatus;
  /** Own experience, or `testimony` (a structured telling, with who told it). */
  readonly origin: MemoryOrigin;
  readonly testimonyFrom?: number;
  readonly evidenceCount: number;
  readonly confidence: number;
  /** Graded against the hidden table and the world's mechanics; 'unverified' = not gradable. */
  readonly truth: RuleTruth;
}

export interface DiscoveryRow {
  readonly id: number;
  /** The body of a person outside the run, not a being. */
  readonly person: boolean;
  readonly material: string;
  readonly gathered: number;
  readonly eaten: number;
  readonly sickened: number;
  readonly hungerChange: number;
  /** Every rule in its knowledge that names this material or its node, whatever its status. */
  readonly rules: readonly DiscoveryRule[];
  /** Words it was told that name this material or its node. */
  readonly toldInWords: readonly { readonly text: string; readonly from: number; readonly tick: number }[];
}

export interface DiscoveryReport {
  /** THE HIDDEN TABLE, and how many nodes of each stand in the world now. Researcher only. */
  readonly materials: readonly { readonly name: string; readonly source: string; readonly nodes: number; readonly effect: EatEffect }[];
  /** One row per body and material with anything to report: a gather, an eating, a rule or a telling. */
  readonly rows: readonly DiscoveryRow[];
}

function mentions(rule: KnowledgeRule, m: UnknownMaterial): boolean {
  const named = (k: string | undefined): boolean => k === m.name || k === m.source;
  switch (rule.kind) {
    case 'context-association':
      return named(rule.objectKind);
    case 'succession':
      return named(rule.causeObject) || named(rule.effectObject);
    case 'craft-recipe':
      return named(rule.output) || Object.keys(rule.inputs).some(named);
    default:
      return false;
  }
}

export function discoveryReport(
  view: RuntimeView,
  unknown: UnknownMaterials,
  tally: DiscoveryTally,
  people: ReadonlySet<number>,
): DiscoveryReport {
  const nodes = new Map<string, number>();
  view.each('ResourceNode', (e) => {
    const kind = (e.components['ResourceNode'] as { kind: string }).kind;
    if (unknown.materialOf(kind)) nodes.set(kind, (nodes.get(kind) ?? 0) + 1);
  });
  const materials = unknown.materials.map((m) => ({ name: m.name, source: m.source, nodes: nodes.get(m.source) ?? 0, effect: m.effect }));

  const ids = [...new Set([...view.agentIds, ...tally.counts.keys()])].sort((a, b) => a - b);
  const rows: DiscoveryRow[] = [];
  for (const id of ids) {
    const mind = view.minds.get(id);
    const knowledge = mind ? mind.knowledge.all() : [];
    const told = mind ? mind.told() : [];
    for (const m of unknown.materials) {
      const t = tally.counts.get(id)?.get(m.name);
      const rules: DiscoveryRule[] = knowledge
        .filter((k) => mentions(k.rule, m))
        .map((k) => ({
          ruleKey: k.ruleKey,
          statement: k.statement,
          status: k.status,
          origin: k.origin,
          ...(k.testimonyFrom !== undefined ? { testimonyFrom: k.testimonyFrom } : {}),
          evidenceCount: k.evidenceCount,
          confidence: k.confidence,
          truth: classifyRuleTruth(k.rule, unknown),
        }));
      const lower = [m.name.toLowerCase(), m.source.toLowerCase()];
      const toldInWords = told
        .filter((h) => lower.some((w) => h.text.toLowerCase().includes(w)))
        .map((h) => ({ text: h.text, from: h.speakerId, tick: h.tick }));
      if (!t && rules.length === 0 && toldInWords.length === 0) continue;
      rows.push({
        id,
        person: people.has(id),
        material: m.name,
        gathered: t?.gathered ?? 0,
        eaten: t?.eaten ?? 0,
        sickened: t?.sickened ?? 0,
        hungerChange: t?.hungerChange ?? 0,
        rules,
        toldInWords,
      });
    }
  }
  return { materials, rows };
}
