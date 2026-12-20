import type { WorldAdapter } from '../contract/adapter.js';
import { WorldGate } from '../contract/gate.js';
import type { ContextRecord, EventId } from '../contract/ids.js';
import type { PlaceRef } from '../contract/space.js';
import { OUTSIDE_SPEAKER_ID } from '../contract/types.js';
import type {
  AgentSnapshot,
  Conversation,
  ConversationLine,
  SaidToAll,
  Goal,
  HeardUtterance,
  KnowledgeRecord,
  KnowledgeRule,
  MemoryRecord,
  MindOutput,
  ThinkInput,
  ThinkTrigger,
  Utterance,
  WorldView,
} from '../contract/types.js';
import { MemoryStream } from '../memory/MemoryStream.js';
import type { ILearner, ProvenanceLevel } from '../learning/ILearner.js';
import { ruleKey } from '../learning/ruleKey.js';
import { ContextMiner } from '../learning/ContextMiner.js';
import { SuccessionMiner } from '../learning/SuccessionMiner.js';
import { SocialMiner } from '../learning/SocialMiner.js';
import { OutcomeMiner } from '../learning/OutcomeMiner.js';
import { CraftObservationMiner } from '../learning/CraftObservationMiner.js';
import { KnowledgeStore, copyRule } from '../knowledge/KnowledgeStore.js';
import type { RuleIntern } from '../knowledge/KnowledgeStore.js';
import { RelationshipStore } from '../relationships/RelationshipStore.js';
import { NarrativeStore } from '../narrative/NarrativeStore.js';
import type { IMind } from '../consciousness/IMind.js';
import { policyFor } from '../consciousness/policy.js';

/** At most this many heard utterances reach a think input. */
export const HEARD_LIMIT = 6;
/** Heard utterances older than this many ticks (half a forager day) are left out. */
export const HEARD_MAX_AGE_TICKS = 1200;
/**
 * A think set off by hearing words waits at least this many ticks after this
 * being's previous hearing-triggered think, so two model-driven beings cannot
 * answer each other faster than this. 30 ticks: 90 s of real time at 1×, 3 s at 30×.
 */
export const REPLY_MIN_GAP_TICKS = 30;
/** At most this many others' conversations reach a think input (those spoken with most recently). */
export const CONVERSATION_PARTNERS_MAX = 4;
/** At most this many lines per conversation, the newest. */
export const CONVERSATION_LINES_MAX = 6;
/** At most this many other told things reach a think input, the newest. */
export const TOLD_PROMPT_LIMIT = 6;
/** At most this many of a being's own words said to no one in particular reach its think input, the newest. */
export const SAID_TO_ALL_MAX = 4;

/**
 * Words someone else said that this being heard: a memory with a `toldBy` (set
 * by the event pipeline for whoever hears an utterance) and words in its
 * utterance. Not the being's own speech (no `toldBy`), and not an idea injected
 * from outside (`toldBy` 0 — a thought, not something heard).
 */
function isHeardWords(m: MemoryRecord, self: number): boolean {
  if (m.toldBy === undefined || m.toldBy === 0 || m.toldBy === self) return false;
  return typeof m.utterance?.text === 'string' && m.utterance.text.length > 0;
}

/** A heard memory as a mind is shown it. Call only when `isHeardWords` holds. */
function heardFrom(m: MemoryRecord, self: number): HeardUtterance {
  const said = m.utterance!;
  return {
    tick: m.tick,
    speakerId: m.toldBy!,
    fromOutside: m.toldBy === OUTSIDE_SPEAKER_ID,
    text: said.text!,
    speechAct: said.speechAct,
    addressedToYou: said.targetId === self,
  };
}

export interface AgentMindOptions {
  /** Consciousness cadence in ticks; staggered per agent id. */
  thinkInterval?: number;
  /** Learning consolidation cadence in ticks; staggered per agent id. */
  consolidateInterval?: number;
  mind?: IMind;
  memoryHotCapacity?: number;
  /** When false, held stories do NOT steer movement (the A/B control). Default true. */
  mythBehavior?: boolean;
  /**
   * When true, watching another craft can teach the recipe (the apprenticeship
   * channel). The A/B control for Phase 3 Exp 1: off = a seeded maker still
   * crafts, but the skill cannot be learned by observation. Default false so
   * existing reflex worlds are unchanged.
   */
  craftLearning?: boolean;
  /**
   * How much evidence each belief keeps about itself. Instrumentation only —
   * no prompt, miner or decision reads it, and every level simulates
   * identically. Default 'compact'. See `ProvenanceLevel`.
   */
  provenance?: ProvenanceLevel;
}

/**
 * Everything subjective about one Gahallian, wired together: the memory
 * stream, the four miners, the knowledge base, the relationship scalars,
 * and a mind. The Body never sees inside this; this never mutates the
 * world. Hosts (the Y0 test harness, the Y1 desktop runner) own the
 * Body⇄AgentMind plumbing.
 *
 * AFTER DEATH this becomes a TOMBSTONE (see `entomb`). What it keeps is fixed
 * by who still reads a dead being:
 *  - `knowledge` — the diffusion analyzer clusters across the dead too; a
 *    belief whose discoverer is gone is how culture is detected at all
 *    (`analysis/diffusion.ts` originator/outlivedOriginator, `society()`,
 *    `Experiment.totalKnowledge`).
 *  - `relationships` — the lab's ties view reads any being's bonds.
 *  - `narratives`, `goals` — `Experiment.consciousState` reads any being's.
 *  - `memory.experienceCounts()` / `totalCount` — what it DID, for the
 *    archetype label `agentDetail` still shows for the dead.
 * Everything else is released, because nothing can read it again.
 */
export class AgentMind {
  readonly memory: MemoryStream;
  readonly knowledge: KnowledgeStore;
  readonly relationships: RelationshipStore;
  readonly narratives = new NarrativeStore();
  readonly learners: ILearner[];
  goals: Goal[] = [];
  /**
   * THIS BEING'S EDGE ONTO ITS WORLD, and the tally of what it was handed that
   * the world has never heard of. The event pipeline forms memories through it
   * so a refusal is attributed to the being it was offered to. An INSTRUMENT:
   * nothing in the simulation reads `counts`, and they stay at zero in a world
   * whose adapter and body agree.
   */
  readonly gate = new WorldGate();

  private readonly world: WorldAdapter;
  private readonly mind: IMind & { readonly lastBranch?: string | null };
  private readonly thinkInterval: number;
  private readonly consolidateInterval: number;
  private readonly mythBehavior: boolean;
  /** Tick of the newest words heard from someone else (-1: none). Read only by `wantsToReply`. */
  private lastHeardTick = -1;
  /** Tick a model think was last handed off for this being, and the last one set off by hearing. */
  private lastModelThinkTick = -1;
  private lastReplyThinkTick = -Infinity;

  /**
   * `world` is the being's whole knowledge of what kind of place it is in, and
   * it is handed in rather than looked up: two experiments in two worlds must
   * be able to run side by side in one process.
   */
  constructor(
    readonly agentId: number,
    world: WorldAdapter,
    options: AgentMindOptions = {},
  ) {
    this.world = world;
    this.memory = new MemoryStream(options.memoryHotCapacity ?? 512);
    const provenance = options.provenance ?? 'compact';
    this.knowledge = new KnowledgeStore(provenance);
    this.relationships = new RelationshipStore(world);
    this.learners = [
      new ContextMiner(world, provenance),
      new SuccessionMiner(world, { provenance }),
      new SocialMiner(world, provenance),
      new OutcomeMiner(world, provenance),
    ];
    if (options.craftLearning) this.learners.push(new CraftObservationMiner(world, provenance));
    // The world's own instinct, or waiting — never another world's (W1-B3).
    this.mind = options.mind ?? policyFor(world);
    this.thinkInterval = options.thinkInterval ?? 120;
    this.consolidateInterval = options.consolidateInterval ?? 300;
    this.mythBehavior = options.mythBehavior ?? true;
  }

  /**
   * Record an experience: memory write, miner counters, relationship
   * deltas, and — when the experience is hearing a share-knowledge
   * utterance — testimony intake, discounted by trust in the speaker.
   *
   * THE MIND'S EDGE (W1-B2). A memory naming an event this world does not
   * declare is refused here, counted, and returns undefined: taken in, it would
   * weigh nothing, move nothing and mine into a belief about a thing that
   * cannot happen. Every path the engine has already passed through
   * `memoryFromEvent`, so this bites what a HOST authors.
   */
  observe(record: Omit<MemoryRecord, 'id'>): MemoryRecord | undefined {
    if (!this.gate.admitMemory(this.world, record)) return undefined;
    const stored = this.memory.append(record);
    if (isHeardWords(stored, this.agentId) && stored.tick > this.lastHeardTick) this.lastHeardTick = stored.tick;
    for (const learner of this.learners) learner.observe(stored);
    if (stored.origin === 'experience') {
      // Scalars move on first-hand interaction only; watching others is
      // miner input (knowledge), not a relationship event.
      for (const partnerId of stored.subjects) {
        this.relationships.applyEvent(partnerId, stored.type, stored.tick);
      }
    } else if (stored.origin === 'observation' && stored.causedBy !== undefined) {
      // …with one explicit exception: watching someone DO a thing can mark you
      // about them (a killing). It marks you about the hand, never about who it
      // was done to, and the store names exactly which events qualify.
      this.relationships.applyObservedEvent(stored.causedBy, stored.type, stored.tick);
    }
    // A story retold to you — you carry it now too (shared narrative → identity).
    if (stored.utterance?.speechAct === 'share-episode' && stored.utterance.narrativeId && stored.utterance.narrativeText) {
      // The LLM share path carries no location; reflex retelling (coPresencePass)
      // carries the real place. First write wins, so this only matters when an
      // LLM hears a story it has no other source for. WHERE a tale with no site
      // is filed is the world's to say (`SpaceOps.unplaced`) — this used to
      // write the origin of a plane it was not supposed to know it had. The age
      // comes from the teller's copy — a tale heard today may be generations
      // old — but only when that claim is a real tick; otherwise the tale is
      // dated from the moment it was heard rather than being refused.
      const claimed = stored.utterance.narrativeFirstTick;
      const origin = claimed !== undefined && Number.isFinite(claimed) && claimed >= 0 ? claimed : stored.tick;
      this.narratives.remember(
        stored.utterance.narrativeId,
        stored.utterance.narrativeText,
        this.world.space.unplaced,
        origin,
        false,
      );
    }
    if (
      stored.utterance?.speechAct === 'share-knowledge' &&
      stored.utterance.rule &&
      stored.toldBy &&
      // A belief about an event, circumstance or drive this world has no name
      // for is not taken in: it could never be reinforced or contradicted, so
      // it would sit in the store forever as unfalsifiable hearsay.
      this.gate.admitTestimony(this.world, stored.utterance.rule)
    ) {
      const trust = (this.relationships.recordFor(stored.toldBy, stored.tick).trust ?? 50) / 100;
      this.knowledge.intakeTestimony(
        stored.utterance.rule,
        stored.utterance.ruleConfidence ?? 0.5,
        trust,
        stored.tick,
        stored.toldBy,
        stored,
      );
    }
    return stored;
  }

  shouldThink(tick: number): boolean {
    return (tick + this.agentId * 7) % this.thinkInterval === 0;
  }

  /** The think cadence in ticks: a model-driven being's periodic think comes once per this many. */
  get thinkEvery(): number {
    return this.thinkInterval;
  }

  /**
   * True when this being heard words from someone else after its last model
   * think was handed off, and its previous hearing-triggered think is at least
   * `REPLY_MIN_GAP_TICKS` ago. Read only by the runtime's model-think step.
   */
  wantsToReply(tick: number): boolean {
    return this.lastHeardTick > this.lastModelThinkTick && tick - this.lastReplyThinkTick >= REPLY_MIN_GAP_TICKS;
  }

  /** The runtime handed off a model think for this being at `tick` (`reply`: set off by hearing). */
  noteModelThink(tick: number, reply: boolean): void {
    this.lastModelThinkTick = tick;
    if (reply) this.lastReplyThinkTick = tick;
  }

  shouldConsolidate(tick: number): boolean {
    return (tick + this.agentId * 13) % this.consolidateInterval === 0;
  }

  /**
   * The being is dead. Release the two tiers only a thinking mind can use —
   * the episodic records (retrieved only by `think`) and the miners' working
   * counters (read only by `consolidate`) — leaving the tombstone above.
   *
   * `intern` collapses the tombstone's rule-derived strings onto shared
   * instances; omitted, the store is simply left as it is.
   *
   * Safe because nothing reaches a dead mind again: the tick loop skips it,
   * `PerceptionSystem.witnessesOf` returns only the living, and `injectIdea`
   * is gated on `alive`. `test/memory-bound.test.ts` holds that empirically.
   */
  entomb(intern?: RuleIntern): void {
    this.memory.release();
    this.learners.length = 0;
    // The beliefs stay, but stop each being a private copy of strings and a
    // rule object every other tombstone holding the belief already has.
    if (intern) this.knowledge.compact(intern);
  }

  /** Run every miner and fold the evidence into the knowledge base. */
  consolidate(tick: number): void {
    for (const learner of this.learners) {
      for (const report of learner.consolidate()) {
        this.knowledge.applyEvidence(report, tick);
      }
    }
    this.relationships.decay(tick);
  }

  /** Assemble the think input — shared by the reflex and LLM paths. */
  buildThinkInput(snapshot: AgentSnapshot, worldView: WorldView, trigger: ThinkTrigger): ThinkInput {
    // The other edge: a body reporting a pressure its world declares no drive
    // for. Nothing is rewritten — the snapshot is what a recorded think was
    // built from, and everything that reads drives reads them in the world's
    // declared order, so an undeclared one is already inert — but it is
    // counted, so that silence is not the only evidence of a mismatch.
    this.gate.admitDrives(this.world, snapshot.needs);
    // Belief → behaviour (Cycle 11): a being's sacred place is the oldest
    // founder/hero story it was TOLD but did not witness — a legend whose place
    // it knows only through the telling, NOT where it lives. This separates the
    // sacred from the dwelling: pilgrimage means travelling to a place you've
    // only heard of, which is the clean test of belief steering behaviour.
    // Tragedy places are likewise ones it only heard of. Selection uses intrinsic
    // story properties only (age, firsthand) — never an analysis label.
    let sacredPlace: PlaceRef | undefined;
    let oldest = Infinity;
    const tragedyPlaces: PlaceRef[] = [];
    if (this.mythBehavior) {
      for (const n of this.narratives.all()) {
        if (n.firsthand) continue; // a place you witnessed is not a place you make pilgrimage to
        const kind = n.id.slice(0, n.id.indexOf(':'));
        if (kind === 'home' || kind === 'slew') {
          if (n.firstTick < oldest) {
            oldest = n.firstTick;
            sacredPlace = n.place;
          }
        } else if ((kind === 'fell' || kind === 'attack') && tragedyPlaces.length < 4) {
          tragedyPlaces.push(n.place);
        }
      }
    }
    const heard = this.heardSince(worldView.tick);
    return {
      snapshot,
      recalledMemories: this.memory.retrieve({ tick: worldView.tick, limit: 24 }),
      knowledge: this.knowledge.held(),
      relationships: this.relationships.asMap(),
      worldView,
      goals: this.goals,
      trigger,
      ...(sacredPlace ? { sacredPlace } : {}),
      ...(tragedyPlaces.length ? { tragedyPlaces } : {}),
      ...(heard.length ? { heard } : {}),
    };
  }

  /**
   * Words this being heard someone else say, newest first, read from its own
   * memories. A heard memory is one with a `toldBy` (the event pipeline sets it
   * for whoever hears an utterance) and words in its utterance. Left out: the
   * being's own speech (no `toldBy`), ideas injected from outside (`toldBy` 0,
   * see `injectIdea` — a thought, not something heard), and anything older than
   * HEARD_MAX_AGE_TICKS. Read only: nothing here touches knowledge.
   */
  private heardSince(tick: number): HeardUtterance[] {
    return this.heardMemories(tick).map((m) => heardFrom(m, this.agentId));
  }

  /** The memories `heardSince` shows, newest first. */
  private heardMemories(tick: number): MemoryRecord[] {
    const heard: MemoryRecord[] = [];
    for (const m of this.memory.newestSince(tick - HEARD_MAX_AGE_TICKS)) {
      if (heard.length >= HEARD_LIMIT) break;
      if (isHeardWords(m, this.agentId)) heard.push(m);
    }
    return heard;
  }

  /**
   * Every free-text thing this being was told and still remembers, newest
   * first: what was said, by whom, when, and whether it was said to this being.
   * Derived from its memory — not a store, and never written to `knowledge`.
   * A structured `share-knowledge` utterance appears here too (its words), and
   * separately reaches the knowledge store through `observe` as testimony.
   */
  told(): HeardUtterance[] {
    const out: HeardUtterance[] = [];
    const held = this.memory.all();
    for (let i = held.length - 1; i >= 0; i--) {
      if (isHeardWords(held[i]!, this.agentId)) out.push(heardFrom(held[i]!, this.agentId));
    }
    return out;
  }

  /**
   * The talk a model-driven being's prompt carries, from its own memory
   * whatever its age:
   *  - `conversations`: for each one it perceives now (`worldView.agents`),
   *    the words that one said that it heard, and its own words addressed to
   *    that one, oldest first — at most `CONVERSATION_LINES_MAX` lines each, for
   *    the `CONVERSATION_PARTNERS_MAX` spoken with most recently. Its own words
   *    said to no one in particular are not attributed to anyone, so not here.
   *  - `saidToAll`: those words — its own utterances with no `targetId` —
   *    newest first, at most `SAID_TO_ALL_MAX`.
   *  - `toldUnchecked`: other things it was told (`told()`), newest first, that
   *    neither `heard` nor `conversations` already shows; at most `TOLD_PROMPT_LIMIT`.
   * Keys are absent when empty, so a being that heard nothing and said nothing
   * gets an input — and a prompt — exactly as before.
   */
  talkContext(worldView: WorldView): Pick<ThinkInput, 'conversations' | 'saidToAll' | 'toldUnchecked'> {
    const self = this.agentId;
    const near = new Set<number>();
    for (const a of worldView.agents) if (a.id !== self) near.add(a.id);
    const held = this.memory.all();
    const byPartner = new Map<number, { memoryId: number; line: ConversationLine }[]>();
    for (const m of held) {
      const said = m.utterance;
      if (!said || typeof said.text !== 'string' || said.text.length === 0) continue;
      let partner: number | undefined;
      let byYou = false;
      if (isHeardWords(m, self)) {
        partner = m.toldBy;
      } else if (m.toldBy === undefined && m.origin === 'experience' && said.targetId !== undefined) {
        // Its own words: the speaker's memory of its utterance has no `toldBy`.
        partner = said.targetId;
        byYou = true;
      }
      if (partner === undefined || !near.has(partner)) continue;
      const lines = byPartner.get(partner) ?? [];
      lines.push({ memoryId: m.id, line: { tick: m.tick, byYou, toId: said.targetId ?? null, speechAct: said.speechAct, text: said.text } });
      byPartner.set(partner, lines);
    }
    const newest = (lines: { line: ConversationLine }[]): number => lines[lines.length - 1]!.line.tick;
    const partners = [...byPartner.entries()]
      .sort((x, y) => newest(y[1]) - newest(x[1]) || x[0] - y[0])
      .slice(0, CONVERSATION_PARTNERS_MAX);
    const shown = new Set<number>(this.heardMemories(worldView.tick).map((m) => m.id));
    const conversations: Conversation[] = partners.map(([withId, lines]) => {
      const kept = lines.slice(-CONVERSATION_LINES_MAX);
      for (const k of kept) shown.add(k.memoryId);
      return { withId, lines: kept.map((k) => k.line) };
    });
    const toldUnchecked: HeardUtterance[] = [];
    for (let i = held.length - 1; i >= 0 && toldUnchecked.length < TOLD_PROMPT_LIMIT; i--) {
      const m = held[i]!;
      if (isHeardWords(m, self) && !shown.has(m.id)) toldUnchecked.push(heardFrom(m, self));
    }
    // Its own memory of its own utterance has no `toldBy` (see `isHeardWords`).
    const saidToAll: SaidToAll[] = [];
    for (let i = held.length - 1; i >= 0 && saidToAll.length < SAID_TO_ALL_MAX; i--) {
      const m = held[i]!;
      const said = m.utterance;
      if (!said || m.toldBy !== undefined || m.origin !== 'experience' || said.targetId !== undefined) continue;
      if (typeof said.text !== 'string' || said.text.length === 0) continue;
      saidToAll.push({ tick: m.tick, speechAct: said.speechAct, text: said.text });
    }
    return {
      ...(conversations.length ? { conversations } : {}),
      ...(saidToAll.length ? { saidToAll } : {}),
      ...(toldUnchecked.length ? { toldUnchecked } : {}),
    };
  }

  think(snapshot: AgentSnapshot, worldView: WorldView, trigger: ThinkTrigger): MindOutput {
    const output = this.mind.think(this.buildThinkInput(snapshot, worldView, trigger));
    this.goals = output.goals;
    return { ...output, utterances: this.resolveSpeech(output.utterances) };
  }

  /**
   * The label the built-in policy gave the branch that chose the plan of the
   * last `think` (`ReflexPolicy.lastBranch`), or null when the policy reports
   * none. Read by the runtime's decision record only; nothing in the run reads it.
   */
  get policyBranch(): string | null {
    return this.mind.lastBranch ?? null;
  }

  /**
   * Apply an externally-produced (e.g. LLM) decision back onto the agent, and
   * hand it back with its speech resolved — the host speaks the RETURNED
   * output, never the raw one.
   */
  applyOutput(output: MindOutput): MindOutput {
    this.goals = output.goals;
    return { ...output, utterances: this.resolveSpeech(output.utterances) };
  }

  /**
   * What leaves the mouth is only ever what this being holds. A mind may
   * CHOOSE what to pass on — by `ruleRef` (the knowledge id its prompt showed
   * it) or `narrativeRef` (a story it carries) — but the rule, the confidence
   * and the story's words are read out of this being's own stores here.
   * Nothing a model wrote is transmitted: an unresolvable (or invented)
   * reference simply leaves plain speech, and the utterance still goes out.
   * Every outgoing utterance is rebuilt field by field, so no payload can ride
   * along unchecked.
   */
  private resolveSpeech(utterances: Utterance[]): Utterance[] {
    return utterances.map((u) => {
      const spoken: Utterance = { speechAct: u.speechAct };
      if (u.targetId !== undefined) spoken.targetId = u.targetId;
      if (u.text !== undefined) spoken.text = u.text;
      if (u.speechAct === 'share-knowledge') {
        const record = this.heldRuleFor(u);
        if (record) {
          spoken.rule = copyRule(record.rule);
          spoken.ruleConfidence = record.confidence;
        }
      } else if (u.speechAct === 'share-episode') {
        // A mind names a story by its opaque ref; `narrativeId` is the raw-id
        // path for minds that already speak the engine's own handles (never
        // the parser, which cannot produce one).
        const story =
          u.narrativeRef !== undefined
            ? this.narratives.findByRef(u.narrativeRef)
            : u.narrativeId !== undefined
              ? this.narratives.get(u.narrativeId)
              : undefined;
        if (story) {
          spoken.narrativeId = story.id;
          spoken.narrativeText = story.text;
          spoken.narrativeFirstTick = story.firstTick;
        }
      }
      return spoken;
    });
  }

  /**
   * The held belief an utterance points at: named by id, or — for minds that
   * attach a rule directly (the reflex path, which reads its rules out of this
   * same store) — confirmed still held before it may be taught.
   */
  private heldRuleFor(u: Utterance): KnowledgeRecord | undefined {
    if (u.ruleRef !== undefined) return this.knowledge.held().find((k) => k.id === u.ruleRef);
    if (!u.rule) return undefined;
    const record = this.knowledge.get(ruleKey(u.rule));
    return record?.status === 'held' ? record : undefined;
  }

  /**
   * Inject an idea from OUTSIDE the world — the user "giving them an idea".
   * It lands as a high-salience thought memory (origin testimony, from the
   * world itself) that surfaces in the agent's next prompt; a conscious agent
   * MAY reason about it and act, or not. The engine never calls this — only
   * the user does. It carries no rule, so it is NOT folded into knowledge:
   * it is a prompt to think, not a fact to believe.
   *
   * The HOST says what kind of happening a whisper from outside is, and what
   * "nowhere in particular" looks like in its world (`heardEvent`,
   * `emptyContext`): the mind has no way to invent either, and inventing them
   * is what this used to do.
   */
  injectIdea(text: string, tick: number, event: EventId, context: ContextRecord): void {
    if (!this.gate.admitMemory(this.world, { type: event })) return;
    this.memory.append({
      tick,
      type: event,
      subjects: [],
      context,
      needDeltas: {},
      outcome: 'neutral',
      summaryText: `A thought came to you: "${text}"`,
      importance: 0.97,
      origin: 'testimony',
      toldBy: 0,
      utterance: { speechAct: 'inform', text },
    });
  }
}
