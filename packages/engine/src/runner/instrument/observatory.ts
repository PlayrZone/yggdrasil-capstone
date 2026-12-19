import type { Animal } from '../../body/WildlifeSystem.js';
import type { ResourceNode } from '../../body/ResourceNodeSystem.js';
import type { Structure } from '../../body/PerceptionSystem.js';
import type { HeardUtterance, KinTie, KnownStory, SimEvent } from '../../contract/types.js';
import type { ObjectKind } from '../../worlds/forager/types.js';
import { classifyFromCounts } from '../../analysis/archetype.js';
import type { Archetype, ArchetypeResult } from '../../analysis/archetype.js';
import type { AgentKnowledge } from '../../analysis/diffusion.js';
import type { Region } from '../../world/regions.js';
import { kinOf } from '../kinship.js';
import type { RuntimeView } from '../RuntimeView.js';

/** The inspector lists at most this many remembered told things, newest first. */
const TOLD_DETAIL_LIMIT = 30;

export interface AgentInfo {
  id: number;
  name: string;
  alive: boolean;
  x: number;
  y: number;
  sleeping: boolean;
  sick: boolean;
  hungerCritical: boolean;
}

/** Lightweight per-frame info for a viewport's instance sync. */
export function agentInfos(view: RuntimeView): AgentInfo[] {
  const infos: AgentInfo[] = [];
  for (const id of view.agentIds) {
    const body = view.agentBody(id);
    const t = view.positionOf(id);
    if (!body || !t) continue;
    infos.push({
      id,
      name: body.name,
      alive: body.alive,
      x: t.x,
      y: t.y,
      sleeping: body.sleepingUntil > view.tick,
      sick: body.sickUntil > view.tick,
      hungerCritical: body.needs.hunger >= 85,
    });
  }
  return infos;
}

/**
 * Wild animals currently roaming (moving — read every frame).
 *
 * Through `view.settled`, so a beast in a tile no being has visited for a
 * season is shown where it WOULD be rather than where it was last stepped.
 */
export function animals(view: RuntimeView): { id: number; x: number; y: number; kind: string }[] {
  const out: { id: number; x: number; y: number; kind: string }[] = [];
  view.each('Animal', (e) => {
    const a = e.components['Animal'] as Animal;
    const at = view.settled.positionOf(e);
    if (at) out.push({ id: e.id, x: at.x, y: at.y, kind: a.kind });
  });
  return out;
}

/**
 * Resource nodes (food, water, ore, …) for the world view. `stock` is the
 * settled stock — what the node holds now, dormant tile or not.
 */
export function resourceNodes(
  view: RuntimeView,
): { id: number; x: number; y: number; kind: string; stock: number }[] {
  const out: { id: number; x: number; y: number; kind: string; stock: number }[] = [];
  view.each('ResourceNode', (e) => {
    if (e.components['Animal']) return; // animals are rendered separately
    const n = e.components['ResourceNode'] as ResourceNode;
    const t = e.components['Transform2D'] as { x: number; y: number } | undefined;
    if (t) out.push({ id: e.id, x: t.x, y: t.y, kind: n.kind, stock: view.settled.stockOf(e) });
  });
  return out;
}

/** Structures the Gahallians have built (shelters, walls, containers, drops). */
export function structures(view: RuntimeView): { id: number; x: number; y: number; kind: string; builtBy: number }[] {
  const out: { id: number; x: number; y: number; kind: string; builtBy: number }[] = [];
  view.each('Structure', (e) => {
    const s = e.components['Structure'] as Structure;
    const t = e.components['Transform2D'] as { x: number; y: number } | undefined;
    if (t) out.push({ id: e.id, x: t.x, y: t.y, kind: s.kind, builtBy: s.builtBy });
  });
  return out;
}

export function recentEvents(view: RuntimeView, limit: number): SimEvent[] {
  return view.eventLog.slice(-limit);
}

/** Behavior-derived archetype label (analysis-side; never read back). */
export function archetypeOf(view: RuntimeView, agentId: number): ArchetypeResult | null {
  const mind = view.minds.get(agentId);
  return mind ? classifyFromCounts(mind.memory.experienceCounts()) : null;
}

export interface AgentDetail {
  id: number;
  name: string;
  alive: boolean;
  x: number;
  y: number;
  region: Region;
  archetype: Archetype | null;
  needs: Record<string, number>;
  traits: Record<string, number>;
  inventory: Record<string, number>;
  /** Held beliefs; `origin` 'testimony' marks one first taken in from a structured telling. */
  knowledge: { statement: string; confidence: number; status: string; origin: string }[];
  /** Every belief taken in from a structured telling (`share-knowledge`), held or still a hypothesis, with who told it. */
  testimony: { statement: string; confidence: number; status: string; from: number | null }[];
  /** Free-text words it was told and still remembers (`AgentMind.told`), newest first. Never knowledge. */
  told: HeardUtterance[];
}

/** Full inspector view of one agent (click-to-select in the lab). */
export function agentDetail(view: RuntimeView, id: number): AgentDetail | null {
  const body = view.agentBody(id);
  const t = view.positionOf(id);
  if (!body || !t) return null;
  const mind = view.minds.get(id);
  const arche = archetypeOf(view, id);
  return {
    id,
    name: view.nameOf(id),
    alive: body.alive,
    x: t.x,
    y: t.y,
    region: view.geography.regionAt(t.x, t.y),
    archetype: arche && arche.sampleSize > 0 ? arche.archetype : null,
    needs: { ...body.needs } as Record<string, number>,
    traits: { ...body.traits } as Record<string, number>,
    inventory: { ...body.inventory } as Record<string, number>,
    knowledge: mind
      ? mind.knowledge.held().slice(0, 30).map((k) => ({ statement: k.statement, confidence: k.confidence, status: k.status, origin: k.origin }))
      : [],
    testimony: mind
      ? mind.knowledge
          .all()
          .filter((k) => k.origin === 'testimony')
          .slice(0, 30)
          .map((k) => ({ statement: k.statement, confidence: k.confidence, status: k.status, from: k.testimonyFrom ?? null }))
      : [],
    told: mind ? mind.told().slice(0, TOLD_DETAIL_LIMIT) : [],
  };
}

export interface ConsciousState {
  name: string;
  conscious: boolean;
  thought: string | null;
  goals: string[];
  stories: KnownStory[];
  kin: KinTie[];
  knowledge: string[];
}

/**
 * A conscious being's inner state, for the observatory: what it is thinking,
 * the goals it pursues, the stories that shaped it, and the family it knows.
 * Answers "what does this being believe, why, and what shaped it" — all from
 * what the being itself holds, nothing engine-only.
 */
export function consciousState(view: RuntimeView, id: number): ConsciousState | null {
  const mind = view.minds.get(id);
  if (!mind) return null;
  return {
    name: view.nameOf(id),
    conscious: view.conscious.has(id),
    thought: view.lastThought.get(id) ?? null,
    goals: mind.goals.map((g) => g.description),
    stories: mind.narratives.all().map((n) => ({ text: n.text, firsthand: n.firsthand })),
    kin: kinOf(view.births, (who) => view.nameOf(who), id),
    knowledge: mind.knowledge.held().slice(0, 12).map((k) => k.statement),
  };
}

/** Living beings who HOLD a craft-recipe for `output` (learned it, may or may
 *  not have crafted yet) — the apprenticeship's reach, distinct from makers. */
export function recipeHolders(view: RuntimeView, output: ObjectKind): number[] {
  const key = `craft:${output}`;
  const holders: number[] = [];
  for (const id of view.agentIds) {
    if (!view.agentBody(id)?.alive) continue;
    const rec = view.minds.get(id)?.knowledge.get(key);
    if (rec && rec.status === 'held') holders.push(id);
  }
  return holders;
}

/** Per-agent held+forming knowledge for the diffusion analyzer. */
export function agentKnowledge(view: RuntimeView): AgentKnowledge[] {
  const out: AgentKnowledge[] = [];
  for (const id of view.agentIds) {
    const mind = view.minds.get(id);
    if (!mind) continue;
    out.push({ agentId: id, alive: view.agentBody(id)?.alive ?? false, knowledge: mind.knowledge.all() });
  }
  return out;
}

export function totalKnowledge(view: RuntimeView): number {
  let total = 0;
  for (const mind of view.minds.values()) total += mind.knowledge.held().length;
  return total;
}
