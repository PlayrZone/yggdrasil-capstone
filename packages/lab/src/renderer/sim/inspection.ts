import { TICKS_PER_DAY } from '@yggdrasil/engine';
import type { DecisionRecord, SimEvent } from '@yggdrasil/engine';

/**
 * WHAT THE WORKER KEEPS FOR THE INSPECTOR, for the whole run (the engine keeps
 * only its last 400 events). Two records, both filled from the run as it goes
 * and answered on request (the `inspect` query), never streamed:
 *  - `InteractionRecord`: every physical act and refusal by any body.
 *  - `DecisionBook`: each body's latest decision records (`Experiment.onDecision`).
 * Neither is read back into the run.
 */

/** The interaction record holds at most this many entries; past it the oldest is dropped and counted. */
export const INTERACTION_RECORD_CAP = 200_000;
/** Decision records kept per body, newest last; older ones are dropped (the body's total still counts them). */
export const DECISIONS_KEPT_PER_BEING = 20;

export interface Interaction {
  tick: number;
  day: number;
  /** The body that acted (a being's or the person's entity id). */
  who: number;
  /** The act, by the engine's own name (Gather, Dig, Eat, Place, …). */
  act: string;
  /** The event the run emitted for it. */
  event: string;
  /** The thing involved, as the event names it (object, node, build or made kind); null when it names none. */
  what: string | null;
  /** The event's first target entity, or null. */
  targetId: number | null;
  /** Where the event happened, in run coordinates. */
  x: number;
  y: number;
  ok: boolean;
  /** The engine's own reason (`IntentRejected.payload.reason`); null when the event carries none. */
  reason: string | null;
}

/** Events that are a body's act succeeding, and the act each is the outcome of. */
const SUCCEEDED: Readonly<Record<string, string>> = {
  GatherSucceeded: 'Gather',
  DugGround: 'Dig',
  PlacedBlock: 'Place',
  AteFood: 'Eat',
  DrankWater: 'Drink',
  BuiltStructure: 'Build',
  Crafted: 'Craft',
  DepositedItem: 'Deposit',
  SeedDeposited: 'Deposit',
  WithdrewItem: 'Withdraw',
  GaveItem: 'Give',
  AttackedAgent: 'Attack',
};

function text(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/**
 * The interaction an event records, or null when it is not a body's physical
 * act or refusal. A refused act is `IntentRejected` (with the engine's reason)
 * or `GatherFailed` (the engine emits it when the node had nothing left). A
 * refused Speak is left out: speech has its own transcript.
 */
export function interactionOf(e: SimEvent): Interaction | null {
  const p = e.payload;
  let act: string;
  let ok: boolean;
  if (e.type === 'IntentRejected') {
    act = text(p['intentKind']) ?? 'unknown';
    if (act === 'Speak') return null;
    ok = false;
  } else if (e.type === 'GatherFailed') {
    act = 'Gather';
    ok = false;
  } else {
    const done = SUCCEEDED[e.type];
    if (done === undefined) return null;
    act = e.type === 'GatherSucceeded' && p['dug'] === true ? 'Dig' : done;
    ok = true;
  }
  return {
    tick: e.tick,
    day: Math.floor(e.tick / TICKS_PER_DAY) + 1,
    who: e.actorId,
    act,
    event: e.type,
    what: text(p['objectKind']) ?? text(p['nodeKind']) ?? text(p['buildKind']) ?? text(p['made']),
    targetId: e.targetIds[0] ?? null,
    x: e.x,
    y: e.y,
    ok,
    reason: text(p['reason']),
  };
}

export interface ActCount {
  act: string;
  ok: number;
  failed: number;
}

/**
 * Every physical act and refusal of the run, oldest first, up to `cap`
 * entries; past that each new entry replaces the oldest and `dropped` counts
 * it. The per-body counts are never capped: they count every entry ever seen.
 */
export class InteractionRecord {
  private readonly entries: Interaction[] = [];
  /** Index of the oldest entry once the record is full. */
  private oldest = 0;
  private droppedCount = 0;
  private readonly counts = new Map<number, Map<string, ActCount>>();

  constructor(readonly cap = INTERACTION_RECORD_CAP) {}

  observe(e: SimEvent): void {
    const entry = interactionOf(e);
    if (entry) this.add(entry);
  }

  add(entry: Interaction): void {
    let byAct = this.counts.get(entry.who);
    if (!byAct) {
      byAct = new Map();
      this.counts.set(entry.who, byAct);
    }
    let count = byAct.get(entry.act);
    if (!count) {
      count = { act: entry.act, ok: 0, failed: 0 };
      byAct.set(entry.act, count);
    }
    if (entry.ok) count.ok++;
    else count.failed++;

    if (this.entries.length < this.cap) {
      this.entries.push(entry);
    } else {
      this.entries[this.oldest] = entry;
      this.oldest = (this.oldest + 1) % this.cap;
      this.droppedCount++;
    }
  }

  get size(): number {
    return this.entries.length;
  }

  /** Entries dropped because the record was full. */
  get dropped(): number {
    return this.droppedCount;
  }

  /** Every held entry, oldest first. */
  all(): Interaction[] {
    return [...this.entries.slice(this.oldest), ...this.entries.slice(0, this.oldest)];
  }

  /** One body's newest held entries, newest first, at most `limit`. */
  recentFor(who: number, limit: number): Interaction[] {
    const out: Interaction[] = [];
    const n = this.entries.length;
    for (let k = n - 1; k >= 0 && out.length < limit; k--) {
      const entry = this.entries[(this.oldest + k) % n]!;
      if (entry.who === who) out.push({ ...entry });
    }
    return out;
  }

  /** One body's successes and failures by act, over the whole run, acts in name order. */
  countsFor(who: number): ActCount[] {
    const byAct = this.counts.get(who);
    if (!byAct) return [];
    return [...byAct.values()].map((c) => ({ ...c })).sort((a, b) => (a.act < b.act ? -1 : a.act > b.act ? 1 : 0));
  }
}

/** The run's decision records kept for export hold at most this many; past it the oldest is dropped and counted. */
export const DECISION_RECORD_CAP = 100_000;
/** The run's transcript kept for export holds at most this many utterances; past it the oldest is dropped and counted. */
export const CONVERSATION_RECORD_CAP = 100_000;

/** A list that keeps the newest `cap` entries and counts the ones it dropped. */
export class CappedLog<T> {
  private readonly entries: T[] = [];
  private oldest = 0;
  private droppedCount = 0;

  constructor(readonly cap: number) {}

  add(entry: T): void {
    if (this.entries.length < this.cap) {
      this.entries.push(entry);
    } else {
      this.entries[this.oldest] = entry;
      this.oldest = (this.oldest + 1) % this.cap;
      this.droppedCount++;
    }
  }

  get size(): number {
    return this.entries.length;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  /** Every held entry, oldest first. */
  all(): T[] {
    return [...this.entries.slice(this.oldest), ...this.entries.slice(0, this.oldest)];
  }
}

/** One utterance of the run, as the lab labels it (for export). */
export interface ConversationLine {
  tick: number;
  day: number;
  /** The speaker's entity id; the person outside the run is the engine's outside-speaker id. */
  speakerId: number;
  /** 'model' (words its language model wrote), 'built-in policy', 'person (body in the run)' or 'person (outside the run)'. */
  source: 'model' | 'built-in policy' | 'person (body in the run)' | 'person (outside the run)';
  speechAct: string;
  targetId: number | null;
  words: string | null;
  /** Who was in earshot when it was said (the run's own perception), nearest first. */
  hearers: { id: number; distance: number; person?: true }[];
}

/** Each body's latest decision records, and how many it has had in all; and every record of the run, for export (capped). */
export class DecisionBook {
  private readonly byBody = new Map<number, { total: number; kept: DecisionRecord[] }>();
  readonly everyRecord = new CappedLog<DecisionRecord>(DECISION_RECORD_CAP);

  observe(record: DecisionRecord): void {
    this.everyRecord.add(record);
    let entry = this.byBody.get(record.beingId);
    if (!entry) {
      entry = { total: 0, kept: [] };
      this.byBody.set(record.beingId, entry);
    }
    entry.total++;
    entry.kept.push(record);
    if (entry.kept.length > DECISIONS_KEPT_PER_BEING) entry.kept.shift();
  }

  /** One body's kept records, newest first, and its total count of decisions. */
  forBody(id: number): { total: number; recent: DecisionRecord[] } {
    const entry = this.byBody.get(id);
    return entry ? { total: entry.total, recent: [...entry.kept].reverse() } : { total: 0, recent: [] };
  }
}
