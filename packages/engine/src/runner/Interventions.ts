import { CRAFT_RECIPES, createGahallianBody } from '../body/index.js';
import type { GahallianBody } from '../body/GahallianBody.js';
import { actionForCore } from '../contract/actions.js';
import { emptyContext, heardEvent } from '../contract/adapter.js';
import type { WorldGate } from '../contract/gate.js';
import { OUTSIDE_SPEAKER_ID } from '../contract/types.js';
import type { Intent, SimEvent, Traits, Utterance } from '../contract/types.js';
import { utteranceText } from '../consciousness/schema.js';
import { at } from '../worlds/forager/space.js';
import type { Needs, ObjectKind } from '../worlds/forager/types.js';
import type { SimRuntime } from './Runtime.js';

const NEED_KEYS = ['hunger', 'rest', 'safety', 'socialConnection'] as const satisfies readonly (keyof Needs)[];

function clampNeed(v: number): number {
  return Math.max(0, Math.min(100, v));
}

/**
 * THE ONE DOOR A NON-NUMBER COULD COME THROUGH (W1-B2 verifier §3, backlog 4).
 *
 * Every event the engine itself emits writes real numbers into its need-delta
 * slots. An AUTHORED event is written by a host, and a slot holding `undefined`
 * — or a string, or `NaN` — used to reach `importanceOf` and make a memory's
 * importance `NaN`, which in turn made one being's eviction order depend on the
 * JavaScript engine's sort. B3 makes `importanceOf` total; this closes the door
 * as well, so the SCAFFOLD LEDGER and the bus agree on what was authored rather
 * than the ledger keeping a value nothing could act on.
 *
 * Clamped to 0, in place, and only where the value is unusable: a deed nobody
 * can measure the effect of moved nothing. Key order is untouched, so a
 * well-formed authored event is byte-identical through here.
 *
 * COUNTED, because a rewrite nobody is told about is indistinguishable from a
 * driver that wrote what came out (W1-B3 verifier, backlog 5). It goes on the
 * run's own gate, beside every other thing the edge had to refuse or repair.
 */
function clampAuthoredDeltas(payload: Record<string, unknown>, gate: WorldGate): void {
  for (const slot of ['needDeltas', 'targetNeedDeltas']) {
    const deltas = payload[slot];
    if (typeof deltas !== 'object' || deltas === null) continue;
    const row = deltas as Record<string, unknown>;
    for (const [drive, value] of Object.entries(row)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        row[drive] = 0;
        gate.noteAuthoredClamp();
      }
    }
  }
}

/** A being that heard an utterance, and how far from where it was said it stood (run units). */
export interface Hearer {
  id: number;
  distance: number;
  /** Present (true) when this is a person's body (`embodyPerson`), not a being. */
  person?: true;
}

/** A person's body is a being's body with these traits: the middle of every scale. */
const PERSON_TRAITS: Traits = { curiosity: 50, aggression: 50, compassion: 50, ambition: 50, loyalty: 50, riskTolerance: 50 };
const PERSON_NAME = 'Person';
const PERSON_NAME_MAX = 40;
/** The fields of a person's act copied to the body as given (Speak builds its utterance from `text` instead). */
const PERSON_FIELDS = ['x', 'y', 'targetId', 'objectKind', 'buildKind', 'durationTicks'] as const;

/**
 * One act for a person's body, in this world's own fields (as a model writes
 * them). `kind` is an act of this world (`MoveTo`, `Gather`, `Eat`, …). For
 * the act that carries speech, `text` is the words and `targetId` the one
 * addressed, if any.
 */
export interface PersonIntent {
  kind: string;
  x?: number;
  y?: number;
  targetId?: number;
  objectKind?: string;
  buildKind?: string;
  durationTicks?: number;
  text?: string;
}

export type PersonCommandResult = { accepted: true } | { accepted: false; reason: string };

/**
 * Who hears an utterance: the living beings the run's own perception puts in
 * range of where it was said (`PerceptionSystem.witnessesOf` — the same call
 * the event pipeline uses, so day and night radii apply), less the speaker,
 * and only those with a mind to remember it — or a person's body, flagged
 * `person`. Read only.
 */
export function hearersOf(rt: SimRuntime, event: SimEvent): Hearer[] {
  const out: Hearer[] = [];
  for (const id of rt.perception.witnessesOf(rt.world, event)) {
    if (id === event.actorId) continue;
    const person = rt.people.has(id);
    if (!person && !rt.minds.has(id)) continue;
    const t = rt.agentEntity(id)?.components['Transform2D'] as { x: number; y: number } | undefined;
    if (!t) continue;
    const distance = Math.hypot(t.x - event.x, t.y - event.y);
    out.push(person ? { id, distance, person: true } : { id, distance });
  }
  return out;
}

/**
 * The beings whose perception includes a person's body right now: every
 * living being with a mind within the perception radius of this tick — the
 * radius each of them sees by (`PerceptionSystem.worldViewFor`), so the
 * answer agrees with their world views. Empty for a dead or unknown person.
 * Read only.
 */
export function seenBy(rt: SimRuntime, personId: number): Hearer[] {
  const t = rt.people.has(personId) ? rt.positionOf(personId) : undefined;
  if (!t || !rt.agentBody(personId)?.alive) return [];
  const out: Hearer[] = [];
  for (const entity of rt.world.spatial.within('GahallianBody', t.x, t.y, rt.perception.radius(rt.tick))) {
    if (entity.id === personId || !rt.minds.has(entity.id)) continue;
    if (!(entity.components['GahallianBody'] as GahallianBody).alive) continue;
    const bt = entity.components['Transform2D'] as { x: number; y: number };
    out.push({ id: entity.id, distance: Math.hypot(bt.x - t.x, bt.y - t.y) });
  }
  return out;
}

/**
 * SANCTIONED SCAFFOLDING (recorded).
 *
 * Experiments legitimately intervene — freedom from want isolates the
 * cultural variable. What was illegitimate was doing it by reaching into
 * bodies, so no captured act could say it had happened. These are the same
 * interventions, through the front door, written into the scaffold ledger and
 * stamped onto every cognition record produced afterwards.
 *
 * Every method here writes to the world, so this is runtime-side, not
 * instrument-side: an intervention is an input, a measurement never is.
 */
export class Interventions {
  constructor(private readonly rt: SimRuntime) {}

  /** Mark a living being CONSCIOUS — from now it reasons via the LLM, born into
   * the culture that already exists around it. The rest stay reflex. */
  makeConscious(id: number): boolean {
    const rt = this.rt;
    if (!rt.minds.has(id) || !rt.agentBody(id)?.alive) return false;
    rt.conscious.add(id);
    rt.scaffold.madeConscious(id, rt.tick);
    return true;
  }

  /**
   * Set needs/health from outside. `patch` is absolute pressure values, not
   * deltas — a driver "provisioning" a being is declaring a state, not nudging
   * one. Returns how many living beings were touched.
   */
  provisionNeeds(
    ids: Iterable<number>,
    patch: Partial<Needs> & { health?: number; clearSickness?: boolean },
  ): number {
    const rt = this.rt;
    const touched: number[] = [];
    for (const id of ids) {
      const body = rt.agentBody(id);
      if (!body?.alive) continue;
      for (const key of NEED_KEYS) {
        const v = patch[key];
        if (v !== undefined) body.needs[key] = clampNeed(v);
      }
      if (patch.health !== undefined) body.health = Math.max(0, Math.min(100, patch.health));
      if (patch.clearSickness) body.sickUntil = 0;
      touched.push(id);
    }
    rt.scaffold.provisionedNeeds(touched, rt.tick);
    return touched.length;
  }

  /**
   * Put items in a being's hands. `mode: 'floor'` tops the stack up to the
   * given count (what the Phase 2 drivers did); `'add'` adds that many.
   */
  grantItems(id: number, items: Partial<Record<ObjectKind, number>>, mode: 'floor' | 'add' = 'floor'): boolean {
    const body = this.rt.agentBody(id);
    if (!body?.alive) return false;
    for (const [kind, n] of Object.entries(items) as [ObjectKind, number][]) {
      const have = body.inventory[kind] ?? 0;
      body.inventory[kind] = mode === 'add' ? have + n : Math.max(have, n);
    }
    this.rt.scaffold.grantedItems(id, this.rt.tick);
    return true;
  }

  /**
   * Move a being. `markMoved` is the spatial index's contract for a position
   * written directly — without it the being stays findable only where it used
   * to be until the next tick reconciles, and a query made in between (say the
   * witnesses of an authored event) would be answered about the old place.
   */
  relocate(id: number, x: number, y: number): boolean {
    const rt = this.rt;
    const entity = rt.agentEntity(id);
    if (!entity) return false;
    const t = entity.components['Transform2D'] as { x: number; y: number } | undefined;
    if (!t) return false;
    t.x = x;
    t.y = y;
    rt.geography.clamp(t);
    rt.world.spatial.markMoved(id);
    rt.scaffold.relocated(id, rt.tick);
    return true;
  }

  /**
   * Emit an event nobody did — an authored deed, to test how a people reads
   * one. The witnesses are resolved before it goes out, so every being it
   * reaches carries the fact in its scaffold from then on.
   */
  authorEvent(event: SimEvent): number {
    const rt = this.rt;
    clampAuthoredDeltas(event.payload, rt.gate);
    const witnesses = rt.perception.witnessesOf(rt.world, event);
    rt.scaffold.authoredEvent(event, witnesses);
    rt.bus.emit(event);
    return witnesses.length;
  }

  /**
   * The person outside the run speaks at a place in it. The words go out as
   * this world's speech event (`heardEvent`) from `OUTSIDE_SPEAKER_ID`, through
   * `authorEvent`, so the scaffold ledger records it and the event pipeline
   * turns it into a memory for exactly the beings within earshot — the same
   * perception radius, day or night, that decides who hears a being.
   *
   * `targetId` addresses one being; it rides only in the utterance, never in
   * the event's `targetIds`, so every hearer (the addressee included) is a
   * bystander and the outside speaker never becomes anyone's relationship
   * partner. The text is cleaned as a model's words are. Returns who heard it
   * and how far away each stood, or null when nothing was said (blank text, a
   * position that is not a number, or a world with no speech event).
   */
  sayAt(text: string, x: number, y: number, targetId?: number): Hearer[] | null {
    const rt = this.rt;
    const clean = utteranceText(text);
    const type = heardEvent(rt.adapter);
    if (clean === undefined || type === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const utterance: Utterance = { speechAct: 'inform', text: clean };
    if (targetId !== undefined && Number.isFinite(targetId)) utterance.targetId = targetId;
    const event: SimEvent = { tick: rt.tick, type, actorId: OUTSIDE_SPEAKER_ID, targetIds: [], x, y, payload: { utterance } };
    const hearers = hearersOf(rt, event);
    this.authorEvent(event);
    return hearers;
  }

  /**
   * A person enters the run as a body: a `GahallianBody` made by the same
   * constructor the beings are born with (middle traits, born now), at (x, y)
   * clamped inside the world's wall. It has no mind and is not on the roster
   * (`agentIds`); everything physical applies to it as to a being. Returns the
   * entity id, or null for a position that is not a number or is deep water.
   */
  embodyPerson(at: { x: number; y: number; name?: string }): number | null {
    const rt = this.rt;
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return null;
    const p = { x: at.x, y: at.y };
    rt.geography.clamp(p);
    if (rt.geography.isDeepWater(p.x, p.y)) return null;
    const name = (typeof at.name === 'string' ? at.name.trim().slice(0, PERSON_NAME_MAX) : '') || PERSON_NAME;
    const entity = rt.world.createEntity({
      Transform2D: { x: p.x, y: p.y },
      GahallianBody: createGahallianBody(name, { ...PERSON_TRAITS }, rt.tick),
    });
    rt.people.add(entity.id);
    rt.scaffold.person({ tick: rt.tick, action: 'enter', personId: entity.id, x: p.x, y: p.y, name });
    return entity.id;
  }

  /** The person's body leaves the run, living or dead; what it carried leaves with it. */
  removePerson(id: number): boolean {
    const rt = this.rt;
    if (!rt.people.has(id)) return false;
    rt.world.removeEntity(id);
    rt.people.delete(id);
    rt.scaffold.person({ tick: rt.tick, action: 'leave', personId: id });
    return true;
  }

  /**
   * One act for a person's body, replacing whatever it was doing. It goes
   * through the same lift → gate → encode a mind's plan takes
   * (`SimRuntime.applyPersonPlan`), so the body enforces the same ranges and
   * preconditions, and a refusal there is an `IntentRejected` (or
   * `GatherFailed`) event like any being's. Accepted means the body was handed
   * the act, not that it will succeed. Every command is written to the
   * scaffold ledger with its tick.
   */
  commandPerson(id: number, intent: PersonIntent): PersonCommandResult {
    const rt = this.rt;
    const body = rt.agentBody(id);
    if (!rt.people.has(id) || !body) return { accepted: false, reason: 'not-a-person' };
    if (!body.alive) return { accepted: false, reason: 'dead' };
    const given: PersonIntent = { kind: String(intent.kind) };
    for (const key of PERSON_FIELDS) if (intent[key] !== undefined) (given as unknown as Record<string, unknown>)[key] = intent[key];
    if (intent.text !== undefined) given.text = String(intent.text);
    const step: Record<string, unknown> = { kind: given.kind };
    let refusal: string | null = null;
    if (given.kind === actionForCore(rt.adapter, 'Say')?.id) {
      // Cleaned exactly as a model's words are; the person's words are always 'inform'.
      const text = utteranceText(given.text ?? '');
      if (text === undefined) refusal = 'nothing-to-say';
      const utterance: Utterance = { speechAct: 'inform', text: text ?? '' };
      if (given.targetId !== undefined) utterance.targetId = given.targetId;
      step['utterance'] = utterance;
    } else {
      for (const key of PERSON_FIELDS) if (given[key] !== undefined) step[key] = given[key];
    }
    const handed = refusal === null ? rt.applyPersonPlan(id, [step as unknown as Intent]) : null;
    const accepted = handed !== null && handed.length > 0;
    if (refusal === null && !accepted) refusal = 'not-an-act-of-this-world';
    rt.scaffold.person({ tick: rt.tick, action: 'command', personId: id, intent: { ...given }, accepted });
    return accepted ? { accepted: true } : { accepted: false, reason: refusal ?? 'refused' };
  }

  /**
   * CULTURAL SEEDING (Exp 10): inject one shared myth into a people, as if long
   * told. `timesHeard` sets its familiarity (high → it becomes the tale told
   * most). It is a STORY the minds then interpret — no behavioural instruction,
   * no role, no incentive. The experiment of whether culture can steer curiosity.
   */
  seedMyth(text: string, opts: { id?: string; x?: number; y?: number; timesHeard?: number; toAgentIds?: number[] } = {}): void {
    const rt = this.rt;
    const id = opts.id ?? 'seed:myth';
    // A myth with no site is anchored at the world's own beginning — the
    // middle of the classic plane, the founding valley on the continent. The
    // scenario's geography says where that is; a host may still name a site,
    // and it names it in this world's own coordinates (W1-B4: the HOST may,
    // the mind may not).
    const x = opts.x ?? rt.geography.origin.x;
    const y = opts.y ?? rt.geography.origin.y;
    const timesHeard = opts.timesHeard ?? 6;
    const ids = opts.toAgentIds ?? rt.agentIds;
    const place = at(x, y);
    for (const aid of ids) {
      const mind = rt.minds.get(aid);
      if (mind) mind.narratives.seed(id, text, place, rt.tick, timesHeard);
    }
    rt.scaffold.seededMyth(id, text, ids, rt.tick);
  }

  /**
   * Phase 3 Exp 1 setup: give a being the SKILL of a craft — as if it had
   * discovered (or long ago been taught) the recipe. It now holds the
   * craft-recipe as firm knowledge and will practise it; whether the skill
   * then SPREADS by observation is the experiment, not this seeding. The
   * recipe's materials come from the engine's one source of truth (CRAFT_RECIPES),
   * so a seeded maker makes exactly what anyone could discover.
   */
  seedRecipe(output: ObjectKind, toAgentIds: number[]): void {
    const rt = this.rt;
    const recipe = CRAFT_RECIPES.find((r) => r.output === output);
    if (!recipe) throw new Error(`no recipe makes ${output}`);
    for (const aid of toAgentIds) {
      const mind = rt.minds.get(aid);
      if (!mind) continue;
      mind.knowledge.applyEvidence(
        {
          rule: { kind: 'craft-recipe', output, inputs: recipe.inputs },
          confidence: 0.95,
          evidenceCount: 6, // > HELD_MIN_EVIDENCE, so it is held from the start
          contradictionCount: 0,
          sourceMemoryIds: [],
        },
        rt.tick,
      );
    }
    rt.scaffold.seededRecipe(output, toAgentIds, rt.tick);
  }

  /**
   * The user gives the Gahallians an idea (never the engine). Lands as a
   * high-salience thought in the target (or every living agent for 'all').
   * Returns how many received it. The doctrine holds: the world seeds nothing;
   * only the human outside may whisper a thought in.
   */
  giveIdea(text: string, target: number | 'all'): number {
    const rt = this.rt;
    const clean = text.trim().slice(0, 200);
    if (!clean) return 0;
    // A thought arrives as the kind of happening this world uses to carry
    // something said, in a context in which nothing this world notices is the
    // case — both read off the adapter, because a whisper from outside comes
    // from nowhere in particular and the mind has no way to invent either. A
    // world with no speech in it cannot be whispered to.
    const heard = heardEvent(rt.adapter);
    if (heard === undefined) return 0;
    const ids = target === 'all' ? rt.agentIds : [target];
    const reached: number[] = [];
    for (const id of ids) {
      const mind = rt.minds.get(id);
      if (mind && rt.agentBody(id)?.alive) {
        // A fresh context per being, as the literal it replaces was: no two
        // memories in the world share one.
        mind.injectIdea(clean, rt.tick, heard, emptyContext(rt.adapter));
        reached.push(id);
      }
    }
    rt.scaffold.gaveIdea(clean, reached, rt.tick);
    return reached.length;
  }
}
