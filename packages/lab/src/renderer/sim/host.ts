import {
  BLOCKED_TICKS_LIMIT,
  CLASSIC_SCALE,
  CLIMB_LIMIT_BLOCKS,
  DROP_LIMIT_BLOCKS,
  ENGINE_VERSION,
  Experiment,
  JournaledBackend,
  OUTSIDE_SPEAKER_ID,
  TICKS_PER_DAY,
  TICKS_PER_SEASON,
  TICKS_PER_YEAR,
  buildRunSave,
  encodeThinkInputPlaces,
  foragerGroundEdges,
  parseMindOutput,
  parseRunSave,
  replayRun,
  saveCheckOf,
  unknownMaterialsEdges,
} from '@yggdrasil/engine';
import type { IMindBackend, IntentKind, ReplayResult, SimEvent, ThinkInput, ThinkPrompt, WorldEdges } from '@yggdrasil/engine';
import {
  ACT_DANGER,
  ACT_DRINKING,
  ACT_EATING,
  ACT_IDLE,
  ACT_RESTING,
  ACT_SOCIAL,
  ACT_WALKING,
  ACT_WORKING,
  allocFrameArrays,
  beingCapacity,
  COND_HURT,
  COND_SICK,
  COND_STARVING,
  frameBuffers,
  GOAL_NONE,
  goalWord,
  INTERACTIONS_SHOWN,
  isDetached,
  KindCodec,
  LAB_GROUND_MOVEMENT,
  MEMORY_PAGE,
  resourceBuffers,
  SPEECH_HEARERS_CAP,
  STAGE_ADULT,
  STAGE_CHILD,
  STAGE_ELDER,
  wildlifeCapacity,
  type AgentDetail,
  type DeathMark,
  type DiscoveryWire,
  type ExportFile,
  type FeedItem,
  type FrameArrays,
  type GroundCellWire,
  type InspectionWire,
  type InventoryUpdate,
  type MindRow,
  type NameUpdate,
  type NodeStockUpdate,
  type PersonEvent,
  type PersonFrame,
  type QueryRequest,
  type QueryResults,
  type SimCommand,
  type SimMessage,
  type SpeechEvent,
  type StructureUpdate,
  type TiesReport,
} from './protocol.js';
import { CappedLog, CONVERSATION_RECORD_CAP, DecisionBook, InteractionRecord, type ConversationLine } from './inspection.js';

/**
 * Wall-clock time model (unchanged from the in-thread clock it replaces): at 1×
 * one sim-day takes 2 real hours, and faster presets fast-forward from there.
 * Movement is interpolated between ticks so beings glide even when a tick is
 * several seconds long.
 */
export const REAL_SECONDS_PER_DAY_AT_1X = 2 * 3600;
export const TICKS_PER_SECOND_AT_1X = TICKS_PER_DAY / REAL_SECONDS_PER_DAY_AT_1X;

/**
 * Longest the host simulates without returning to its caller. Inside a worker
 * the *only* reason to yield is command latency, so this is the worst-case
 * delay before a click is answered — everything else is pure overhead, paid
 * once per slice. Measured over 10 s at 2400× on a 300-being world, yielding
 * between pumps as the worker does: 8 ms → 698 ticks/s, 16 ms → 796, 32 ms →
 * 798, against the 800 ticks/s that 2400× asks for. 16 reaches the asked-for
 * rate; 32 adds nothing and doubles the worst case for a click.
 *
 * Ticks that do not fit are dropped, never queued: a world that cannot keep up
 * runs slower — and says so, through `achievedMult`.
 */
const ADVANCE_BUDGET_MS = 16;
/** Ticks per uninterrupted chunk — bounds how far a single chunk can overshoot the budget. */
const TICK_CHUNK = 4;
const FRAME_INTERVAL_MS = 15;
const STATS_INTERVAL_MS = 250;
const DETAIL_INTERVAL_MS = 500;
const STRUCTURE_SCAN_MS = 500;
const FEED_CAP = 50;
/**
 * Events scanned per stats tick for the world view. Wider than the feed's
 * window because a death or an utterance is a thing to DRAW, and at 2400× a
 * quarter-second holds far more than fifty events; the feed still shows the
 * newest fifty of them.
 */
const VISUAL_EVENT_CAP = 240;
/** Recycled frame buffers held back from the pool's growth. */
const POOL_MAX = 3;
/** Change sets are bounded: a stalled tab must not grow an unbounded queue. */
const CHANGE_QUEUE_CAP = 256;

/**
 * Maturity, mirroring the engine's own rule (`ADULT_AGE` in Experiment, one
 * season). The engine does not export it and this view must not guess at it
 * differently, so it is stated once, here, in the engine's own units.
 */
const ADULT_AGE = TICKS_PER_SEASON;
/** Where the view starts calling a being an elder. Nothing in the sim turns on it. */
const ELDER_AGE = TICKS_PER_YEAR;
/** How long after violence a being still reads as hurt. */
const HURT_TICKS = 180;

/** Averaging window for the achieved-speed read-out, and how fast it follows a change. */
const RATE_WINDOW_MS = 1500;
const RATE_SMOOTHING = 0.4;

/**
 * A bond worth drawing. Trust and friendship start at neutral (50 each) and
 * fear at 0, so a record that has never moved scores exactly 100; anything
 * above that is someone this being has actually grown closer to than to a
 * stranger, and the strongest few are what the world view threads together.
 */
const BOND_THRESHOLD = 100;
const BOND_LIMIT = 6;

/**
 * Intent → what the view calls it. The engine's plan step is the truest
 * statement of what a being is doing, so this is a straight translation and not
 * an inference.
 */
const ACT_BY_INTENT: Record<IntentKind, number> = {
  MoveTo: ACT_WALKING,
  Follow: ACT_WALKING,
  Gather: ACT_WORKING,
  Dig: ACT_WORKING,
  Place: ACT_WORKING,
  Craft: ACT_WORKING,
  Build: ACT_WORKING,
  Deposit: ACT_WORKING,
  Withdraw: ACT_WORKING,
  Eat: ACT_EATING,
  Drink: ACT_DRINKING,
  Sleep: ACT_RESTING,
  Speak: ACT_SOCIAL,
  Give: ACT_SOCIAL,
  Attack: ACT_DANGER,
  Flee: ACT_DANGER,
  Idle: ACT_IDLE,
};

/** Night, exactly as the engine draws the line (`isNight`): the last third of a day. */
const NIGHT_FROM = 2 / 3;
/** Dusk and dawn are folded INSIDE the engine's night, so full light never outlasts the sim's day. */
const DUSK_TO = NIGHT_FROM + 0.04;
const DAWN_FROM = 0.96;

/** 1 in full daylight, 0 in the dark. */
export function daylightAt(tick: number): number {
  const f = (((tick % TICKS_PER_DAY) + TICKS_PER_DAY) % TICKS_PER_DAY) / TICKS_PER_DAY;
  if (f < NIGHT_FROM) return 1;
  if (f < DUSK_TO) return 1 - (f - NIGHT_FROM) / (DUSK_TO - NIGHT_FROM);
  if (f < DAWN_FROM) return 0;
  return (f - DAWN_FROM) / (1 - DAWN_FROM);
}

export interface HostPort {
  post(message: SimMessage, transfer?: ArrayBuffer[]): void;
}

/** Per-being interpolation + presentation track, updated in place (never reallocated). */
interface Track {
  x: number;
  y: number;
  px: number;
  py: number;
  heading: number;
  act: number;
  cond: number;
  stage: number;
  /** Need pressure in [0, 100], rounded for the wire. 0 is satisfied. */
  hunger: number;
  rest: number;
  /** The current plan step's intent, by `GOAL_WORDS` code, or `GOAL_NONE`. */
  goal: number;
  /** 1-based step within the plan, and how long the plan is. 0 when there is none. */
  planAt: number;
  planOf: number;
  /** Tick until which violence still shows on this being. */
  hurtUntil: number;
  stamp: number;
}

/**
 * Intent → the wire's goal code. The same translation as `ACT_BY_INTENT`, in the
 * other axis: that one says what a being is doing, this says what it is for.
 * Both are straight reads of the engine's plan step, never inferences.
 */
const GOAL_BY_INTENT: Record<IntentKind, number> = {
  MoveTo: 0, Gather: 1, Dig: 2, Eat: 3, Drink: 4, Sleep: 5, Build: 6, Deposit: 7,
  Withdraw: 8, Give: 9, Attack: 10, Craft: 11, Speak: 12, Follow: 13, Flee: 14, Idle: 15, Place: 16,
};

/** Need pressure onto the wire's byte lane, clamped — the engine's [0, 100]. */
function need(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** A number to one decimal, for the person's read-outs. */
function tenth(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
}

/** A node's stock as the wire carries it (Uint16). */
function stockOnWire(stock: number): number {
  return Number.isFinite(stock) ? Math.max(0, Math.min(65535, Math.round(stock))) : 0;
}

/** What the feed calls the person's body. */
const YOUR_BODY = 'you (your body in the run)';

/** The body's refusals, in the run's own terms (classic scale, which is what the lab runs). */
const REFUSAL_WORDS: Record<string, string> = {
  'out-of-range': `too far (the run's reach is ${CLASSIC_SCALE.interactRange} m)`,
  'not-in-inventory': 'you carry none',
  'no-receiver': `no living body within ${CLASSIC_SCALE.giveRange} m to take it`,
  'no-water': `no water source within ${CLASSIC_SCALE.giveRange} m`,
  'no-target': 'no place to go to',
  'nothing-to-say': 'nothing to say',
  'at-floor': 'the hole is as deep as the run lets it go',
  'at-ceiling': 'the pile is as high as the run lets it go',
  occupied: 'a living body stands there',
  'not-placeable': 'only stone, clay or wood can be placed',
  blocked: `blocked — the straight way was refused ${BLOCKED_TICKS_LIMIT} ticks in a row (ground more than ${CLIMB_LIMIT_BLOCKS} blocks higher or ${DROP_LIMIT_BLOCKS} blocks lower, the world's wall or another living body)`,
};

/** An event by or aimed at the person's body, in words. */
function personPhrase(e: SimEvent): string {
  if (e.type === 'IntentRejected') {
    const reason = String(e.payload['reason'] ?? '');
    const kind = String(e.payload['intentKind'] ?? 'act');
    return `could not ${kind === 'MoveTo' ? 'move' : kind.toLowerCase()}: ${REFUSAL_WORDS[reason] ?? reason}`;
  }
  if (e.type === 'GatherFailed') return `could not gather: the ${String(e.payload['nodeKind'] ?? 'node')} is empty`;
  return eventPhrase(e.type, e.payload);
}

/** Unsaid model-written lines kept per being for `take` (a plan that was replaced never says its lines). */
const MODEL_WORDS_KEPT = 32;

/**
 * Per being, the words its language model wrote that it has not yet said,
 * oldest first (at most MODEL_WORDS_KEPT), from every reply the run received —
 * live, or replayed in a restore (`JournaledBackend`'s reply hook).
 */
export class ModelWords {
  private readonly byBeing = new Map<number, string[]>();

  constructor(private readonly adapter: WorldEdges['adapter']) {}

  /** A reply came back for this being: keep the words of its utterances, read exactly as the engine reads them. */
  note(being: number, raw: string): void {
    try {
      const said = parseMindOutput(raw, this.adapter).utterances;
      const words = (this.byBeing.get(being) ?? []).concat(said.flatMap((u) => (typeof u.text === 'string' && u.text.length > 0 ? [u.text] : [])));
      this.byBeing.set(being, words.slice(-MODEL_WORDS_KEPT));
    } catch {
      // Not a reply the engine will accept; the engine says so and falls back.
    }
  }

  /**
   * Whether this being saying `text` now is saying words its language model
   * wrote and has not yet said. Asked once per utterance, as it is spoken: a
   * match is used up, so a model's line marks one utterance and a later
   * built-in line with the same words is not taken for it.
   */
  take(being: number, text: string): boolean {
    const words = this.byBeing.get(being);
    const at = words ? words.indexOf(text) : -1;
    if (at < 0) return false;
    words!.splice(at, 1);
    return true;
  }
}

/**
 * The renderer-side mind backend, moved into the worker. It is pure transport:
 * a conscious being's situation goes out as an `llm-request`, the UI thread
 * forwards it over the preload bridge (where the Fireworks key lives, in main),
 * and the model's raw text comes back as an `llm-result`. All
 * parsing/validation/fallback stays in the engine's LlmMind.
 */
export class ProxyMindBackend implements IMindBackend {
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (text: string) => void; reject: (e: Error) => void }>();

  constructor(
    readonly modelId: string,
    private readonly port: HostPort,
    /** The world the engine composed the prompt from — main checks against it.
     *  ITS EDGES, not just its tables: writing the places out is the codec's,
     *  and since round 4 a codec is handed over rather than looked up. */
    private readonly world: WorldEdges,
    /** The run's seed, carried to main's call log. */
    private readonly seed = '',
  ) {}

  /**
   * Both halves go on the wire: the exact messages the engine composed, and the
   * situation they were composed from. The engine's contract is that a
   * transport backend sends `prompt` and nothing else — recomposing from
   * `input` is what made the record disagree with what was actually sent.
   *
   * THE PLACES ARE WRITTEN OUT FIRST (W1-B4 round 3). Since the mind stopped
   * holding coordinates a place is an opaque handle whose whole state is
   * private, and `postMessage` copies own enumerable properties — so a place
   * that crossed untranslated would arrive as `{}`, the IPC gate would refuse
   * the input and no conscious being in the lab would ever think. The world
   * writes each one as the fields it writes a place with, which is byte for byte
   * what used to cross when a place WAS those fields; main reads them back with
   * the same world before it rebuilds the prompt it is about to pay for.
   */
  complete(prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    const reqId = ++this.seq;
    const sent = encodeThinkInputPlaces(this.world.codec, input);
    return new Promise<string>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.port.post({ kind: 'llm-request', reqId, prompt, input: sent, worldId: this.world.adapter.id, seed: this.seed });
    });
  }

  settle(reqId: number, text?: string, error?: string): void {
    const waiter = this.pending.get(reqId);
    if (!waiter) return; // a reply for a disposed world
    this.pending.delete(reqId);
    if (error !== undefined) waiter.reject(new Error(error));
    else waiter.resolve(text ?? '');
  }

  /** Fail everything in flight — the world they were thinking for is gone. */
  abort(): void {
    for (const waiter of this.pending.values()) waiter.reject(new Error('DISPOSED'));
    this.pending.clear();
  }
}

/** Humanize raw event types for the feed. */
function eventPhrase(type: string, payload: Record<string, unknown>): string {
  switch (type) {
    case 'GatherSucceeded': return payload['dug'] ? `dug ${payload['objectKind']}` : `gathered ${payload['objectKind'] ?? 'something'}`;
    case 'GatherFailed': return 'found nothing to gather';
    case 'AteFood': return `ate ${payload['objectKind'] ?? 'food'}`;
    case 'BecameSick': return 'fell sick';
    case 'Recovered': return 'recovered';
    case 'AgentDied': return `died (${payload['cause'] ?? 'unknown'})`;
    case 'BuiltStructure': return `built a ${payload['buildKind'] ?? 'structure'}`;
    case 'SeedDeposited': return 'planted a seed';
    case 'PlantSprouted': return 'watched a seed sprout';
    case 'GaveItem': return `shared ${payload['objectKind'] ?? 'an item'}`;
    case 'AttackedAgent': return 'attacked another';
    case 'AttackedByPredator': return `was attacked by a ${payload['predator'] ?? 'predator'}!`;
    case 'FoughtPredator': return `fought off a ${payload['predator'] ?? 'predator'}`;
    case 'KilledPredator': return `KILLED a ${payload['predator'] ?? 'predator'}!`;
    case 'Crafted': return `crafted a ${payload['made'] ?? 'tool'}`;
    case 'DugGround': return `dug a block of ${payload['objectKind'] ?? 'ground'} out of the ground (level now ${payload['level'] ?? '?'})`;
    case 'PlacedBlock': return `placed a block of ${payload['objectKind'] ?? 'something'} (level now ${payload['level'] ?? '?'})`;
    case 'NodeExhausted': return `took the last of a ${payload['objectKind'] ?? 'node'}: it is used up`;
    case 'ChildBorn': return 'a child was born';
    case 'SleptInShelter': case 'Slept': return 'slept';
    // "IntentRejected" = a plan step the world wouldn't allow (e.g. out of range,
    // no wood) — the agent just tries something else. Normal, not an error.
    case 'IntentRejected': return `couldn't ${payload['intentKind'] ?? 'act'} (${payload['reason'] ?? '—'})`;
    default: return type.replace(/([A-Z])/g, ' $1').trim().toLowerCase();
  }
}

/**
 * Owns the Experiment and the sim clock, off the UI thread.
 *
 * Deliberately a plain class over a `HostPort` and an injected clock: the
 * worker is a ten-line shell around it, and the whole thing — command
 * handling, pacing, frame encoding, equivalence with an in-thread run — is
 * testable in Node with no Worker at all.
 */
export class SimHost {
  private exp: Experiment | null = null;
  private backend: ProxyMindBackend | null = null;
  /** The run's model backend as the engine sees it: `backend` (or nothing, in a restore without a key) with every call written down, for saves. */
  private journal: JournaledBackend | null = null;
  private words: ModelWords | null = null;
  /** Every utterance of the run, labelled as the lab labels it, for export (capped). */
  private conversation = new CappedLog<ConversationLine>(CONVERSATION_RECORD_CAP);
  /** While a restore replays: every command but cancel, dispose, acks and model results waits for it. */
  private restoring = false;
  private restoreCancelled = false;
  /** Bumped by every dispose, so a replay whose world was dropped stops and installs nothing. */
  private worldToken = 0;
  private running = false;
  private speedMult = 1;
  private framesOn = true;
  private selectedId: number | null = null;

  private accumulator = 0;
  private lastPump = 0;
  private lastFrame = 0;
  private lastStats = 0;
  private lastDetail = 0;
  private lastStructureScan = 0;
  /** Wall time of the last advance + how long the step it produced should take. */
  private stepWall = 0;
  private stepDurationMs = 0;

  private readonly tracks = new Map<number, Track>();
  private snapshotSeq = 0;
  /**
   * Rebuilt for every world. A codec that outlived its world would keep handing
   * out codes the view already has names for while the view, which forgets its
   * table when the world changes, had nothing to map them with — wildlife drawn
   * as the wrong species, silently.
   */
  private animalKinds = new KindCodec();
  private wildIds = new Int32Array(0);
  private wildPos = new Float32Array(0);
  private wildKind = new Uint8Array(0);
  private wildCount = 0;
  private readonly seenStructures = new Set<number>();
  private structureQueue: StructureUpdate[] = [];
  /** Names already on the wire, so a name travels once rather than every frame. */
  private sentNames = new Map<number, string>();
  private nameQueue: NameUpdate[] = [];
  /** Each being's inventory as last put on the wire (JSON of its non-zero items), so an unchanged one is not re-sent. */
  private sentInventories = new Map<number, string>();
  private inventoryQueue: InventoryUpdate[] = [];
  private deathQueue: DeathMark[] = [];
  private speechQueue: SpeechEvent[] = [];
  /** Every body the person has had in this run (a new one on each Enter), so their words are never shown as a being's. */
  private readonly personBodies = new Set<number>();
  /** Utterances that were words a language model wrote, marked as they were spoken. */
  private modelSpoken = new WeakSet<SimEvent>();
  /** The person's body in the run (an entity id), or null; and where it was at the last two captures, for interpolation. */
  private personId: number | null = null;
  private personAt = { x: 0, y: 0, px: 0, py: 0 };
  private personEventQueue: PersonEvent[] = [];
  /** Each resource node's stock as last put on the wire. */
  private sentStock = new Map<number, number>();
  private nodeStockQueue: NodeStockUpdate[] = [];
  /** Where the ground's change list was last read up to, and whether the next frame carries every edited cell. */
  private groundCursor = 0;
  private groundResend = true;
  /** Every physical act and refusal of this run, and each body's latest decisions — for the `inspect` query (see `inspection.ts`). */
  private interactions = new InteractionRecord();
  private decisions = new DecisionBook();
  private lastEventCount = 0;
  private feedSeq = 0;
  private readonly pool: FrameArrays[] = [];

  /** True when ticks have run since the last capture — the frame owes a snapshot. */
  private stale = false;
  /** Achieved-speed window: ticks actually run since `rateWindowStart`. */
  private rateTicks = 0;
  private rateWindowStart = 0;
  private achievedMult = 0;
  private ticksDropped = 0;

  constructor(
    private readonly port: HostPort,
    private readonly now: () => number,
  ) {}

  /** The live experiment. Exposed for the equivalence test; nothing else reads it. */
  get experiment(): Experiment | null {
    return this.exp;
  }

  /**
   * Milliseconds until the host next has something to do, or -1 when it has
   * nothing at all (no world, or paused). The worker sleeps on this instead of
   * spinning: a paused or slow world must not keep a core warm.
   */
  nextWakeMs(): number {
    if (!this.exp || !this.running) return -1;
    const now = this.now();
    let wait = this.lastStats + STATS_INTERVAL_MS - now;
    if (this.framesOn) wait = Math.min(wait, this.lastFrame + FRAME_INTERVAL_MS - now);
    if (this.selectedId !== null) wait = Math.min(wait, this.lastDetail + DETAIL_INTERVAL_MS - now);
    const ticksPerMs = (TICKS_PER_SECOND_AT_1X * this.speedMult) / 1000;
    if (ticksPerMs > 0) wait = Math.min(wait, (1 - this.accumulator) / ticksPerMs);
    return Math.max(0, wait);
  }

  handle(cmd: SimCommand): void {
    try {
      this.dispatch(cmd);
    } catch (e) {
      // A throw must never leave the asker waiting: a query gets a refusal it
      // can settle on, anything else gets reported.
      const message = e instanceof Error ? e.message : String(e);
      if (cmd.kind === 'query') this.port.post({ kind: 'query-failed', reqId: cmd.reqId, message });
      else this.port.post({ kind: 'error', message });
    }
  }

  private dispatch(cmd: SimCommand): void {
    if (this.restoring && !['restore-cancel', 'dispose', 'ack', 'llm-result', 'speed', 'frames'].includes(cmd.kind)) {
      if (cmd.kind === 'query') this.port.post({ kind: 'query-failed', reqId: cmd.reqId, message: 'RESTORING' });
      return;
    }
    switch (cmd.kind) {
      case 'create':
        this.create(cmd.seed, cmd.population, cmd.llm, cmd.groundBlockM, cmd.unknownSeed ?? null);
        break;
      case 'run':
        this.running = cmd.running;
        this.lastPump = 0; // a resume must not catch up on the time it was paused
        this.accumulator = 0;
        this.resetRateWindow();
        if (!cmd.running) {
          this.scanStocks();
          this.emitFrame(this.now());
          this.emitStats();
        }
        break;
      case 'speed':
        this.speedMult = cmd.mult > 0 ? cmd.mult : 1;
        this.accumulator = 0;
        this.resetRateWindow();
        break;
      case 'frames':
        this.framesOn = cmd.on;
        if (cmd.on) {
          this.scanStructures(); // catch up on everything raised while nobody looked
          this.scanStocks();
          this.groundResend = true;
          this.capture(this.now());
          this.emitFrame(this.now());
        }
        break;
      case 'select':
        this.selectedId = cmd.id;
        this.emitDetail();
        break;
      case 'idea':
        this.exp?.giveIdea(cmd.text, cmd.targetId);
        break;
      case 'say':
        // A paused world sends no frames on its own, so the words go out now.
        if (this.exp?.sayAt(cmd.text, cmd.x, cmd.y, cmd.targetId) && !this.running) {
          this.emitFrame(this.now());
          this.emitStats();
        }
        break;
      case 'enter':
      case 'leave':
      case 'person':
        this.personCommand(cmd);
        break;
      case 'query':
        this.answer(cmd.reqId, cmd.request);
        break;
      case 'ack':
        if (this.pool.length < POOL_MAX && !isDetached(cmd.arrays)) this.pool.push(cmd.arrays);
        break;
      case 'llm-result':
        this.backend?.settle(cmd.reqId, cmd.text, cmd.error);
        break;
      case 'mind':
        this.mindCommand(cmd.id);
        break;
      case 'restore':
        void this.restore(cmd.save, cmd.llm);
        break;
      case 'restore-cancel':
        this.restoreCancelled = true;
        break;
      case 'dispose':
        this.dispose();
        break;
    }
  }

  /**
   * One slice of work: advance the world by however much wall time has passed
   * (bounded by the budget), then emit whatever is due.
   *
   * Reading the world is deliberately NOT part of advancing it. `agentInfos()`
   * and `animals()` allocate a fresh object per being per call, and a pump at
   * 2400× happens ~700×/s — ten times the rate anything is drawn at. So a
   * snapshot is taken only when a frame is actually going out.
   */
  pump(): void {
    const exp = this.exp;
    if (!exp || !this.running) return;
    const now = this.now();
    const dt = this.lastPump ? now - this.lastPump : 16;
    this.lastPump = now;

    this.accumulator += (dt * TICKS_PER_SECOND_AT_1X * this.speedMult) / 1000;
    const due = Math.floor(this.accumulator);
    if (due > 0) {
      this.accumulator -= due;
      const done = this.advanceTicks(due);
      this.ticksDropped += due - done;
      this.rateTicks += done;
      if (done > 0) {
        this.stale = true;
        // Only while something is drawing: the scan queues work for the next
        // frame, and with no frames coming that queue would grow for as long as
        // the world is left on another tab.
        const after = this.now();
        if (this.framesOn && after - this.lastStructureScan >= STRUCTURE_SCAN_MS) {
          this.lastStructureScan = after;
          this.scanStructures();
          this.scanStocks();
        }
      }
    }

    if (this.framesOn && now - this.lastFrame >= FRAME_INTERVAL_MS) {
      this.capture(now);
      this.emitFrame(now);
    }
    if (now - this.lastStats >= STATS_INTERVAL_MS) this.emitStats();
    if (this.selectedId !== null && now - this.lastDetail >= DETAIL_INTERVAL_MS) this.emitDetail();
  }

  /**
   * Read the world into the interpolation tracks, once per frame at most. The
   * span between two captures is the step the next frames interpolate across —
   * three seconds at 1×, sixteen milliseconds at 2400×.
   */
  private capture(now: number): void {
    if (!this.stale) return;
    this.stale = false;
    this.rollTracks();
    this.snapshot();
    this.stepDurationMs = Math.max(16, now - this.stepWall);
    this.stepWall = now;
  }

  private resetRateWindow(): void {
    this.rateTicks = 0;
    this.rateWindowStart = this.now();
    this.achievedMult = 0;
  }

  // ── world lifecycle ────────────────────────────────────────────────────────

  private create(
    seed: string,
    population: number,
    llm: { model: string } | null,
    groundBlockM: number | null,
    unknownSeed: string | null,
  ): void {
    this.dispose();
    const edges = edgesFor(unknownSeed);
    this.backend = llm ? new ProxyMindBackend(llm.model, this.port, edges, seed) : null;
    const words = new ModelWords(edges.adapter);
    this.words = words;
    this.journal = llm && this.backend ? new JournaledBackend(llm.model, this.backend, [], (being, raw) => words.note(being, raw)) : null;
    const exp = new Experiment({
      seed,
      agentCount: population,
      ...(unknownSeed === null ? {} : { unknownMaterials: { seed: unknownSeed } }),
      sharedGround: true,
      // Whether every body's walk obeys that ground and the other bodies (engine `groundMovement`).
      ...(LAB_GROUND_MOVEMENT ? { groundMovement: true } : {}),
      // A model-driven being thinks again when it hears words, and its prompt
      // carries its conversations and what it was told (engine `conversation`).
      // Reflex beings are untouched by it.
      conversation: true,
      ...(groundBlockM !== null ? { groundCellSize: groundBlockM, groundBlockHeight: groundBlockM } : {}),
      ...(this.journal ? { mindBackend: this.journal } : {}),
    });
    this.journal?.attachClock(exp);
    this.watch(exp);
    this.announce(exp);
  }

  /** What the run is told and kept of as it goes: speech, the person's events, interactions, decisions. */
  private watch(exp: Experiment): void {
    // Utterances are taken as they happen: who heard one is a question about
    // where everyone stood at that moment, which a later scan cannot answer.
    exp.bus.on((e) => {
      if (e.type === 'UtteranceSpoken') {
        this.classifySpeech(exp, e);
        this.recordLine(exp, e);
        this.queueSpeech(exp, e);
      }
      const pid = this.personId;
      if (pid !== null && (e.actorId === pid || e.targetIds.includes(pid))) this.queuePersonEvent(exp, e, pid);
      this.interactions.observe(e);
    });
    exp.onDecision((record) => this.decisions.observe(record));
  }

  /** Make `exp` the live world and tell the UI about it (a new world, or a verified restore). */
  private announce(exp: Experiment): void {
    this.exp = exp;
    this.speechQueue = []; // a restore's replay said these; they are not news
    this.personEventQueue = [];
    this.animalKinds = new KindCodec(); // a new world names its own wildlife
    this.accumulator = 0;
    this.lastPump = 0;
    this.lastEventCount = exp.eventCount;
    this.stepWall = this.now();
    this.stepDurationMs = 0;
    this.stale = false;
    this.ticksDropped = 0;
    this.resetRateWindow();
    this.snapshot(); // a fresh world has nowhere to interpolate from: px === x

    const nodes = exp.resourceNodes();
    const kinds = new KindCodec();
    const pos = new Float32Array(nodes.length * 2);
    const kind = new Uint8Array(nodes.length);
    const ids = new Int32Array(nodes.length);
    const stock = new Uint16Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      pos[i * 2] = n.x;
      pos[i * 2 + 1] = n.y;
      kind[i] = kinds.codeOf(n.kind);
      ids[i] = n.id;
      stock[i] = stockOnWire(n.stock);
      this.sentStock.set(n.id, stock[i]!);
    }
    const resources = { kinds: kinds.names(), count: nodes.length, pos, kind, ids, stock };
    const report = exp.discoveryReport();
    const options = exp.createdOptions();
    const unknownSeed = options.unknownMaterials?.seed;
    const unknown = unknownSeed !== undefined && report ? { seed: unknownSeed, materials: report.materials.map((m) => ({ name: m.name, source: m.source })) } : null;
    const population = options.agentCount ?? exp.agentIds.length;
    this.port.post({ kind: 'world', seed: exp.seed, population, backend: exp.backendLabel, resources, ground: exp.groundGrid, unknown }, resourceBuffers(resources));
    this.scanStructures();
    this.emitFrame(this.now());
    this.emitStats();
  }

  /**
   * Restore a save: a fresh run from its options, replayed to its tick with its
   * recorded inputs and model replies (`replayRun`; the model is never called
   * during the replay), then compared with the saved fingerprint. Only a
   * verified run becomes the world; a refused or cancelled one is dropped.
   */
  private async restore(raw: unknown, llm: { model: string } | null): Promise<void> {
    this.dispose();
    const token = this.worldToken;
    const read = parseRunSave(raw);
    if (!read.ok) {
      this.port.post({ kind: 'restore-result', result: { status: 'refused', expected: null, got: null, problems: [read.reason] } });
      return;
    }
    const save = read.save;
    const edges = edgesFor(save.options.unknownMaterials?.seed ?? null);
    const proxy = llm && save.model ? new ProxyMindBackend(llm.model, this.port, edges, save.options.seed) : null;
    const words = new ModelWords(edges.adapter);
    this.backend = proxy;
    this.words = words;
    this.restoring = true;
    this.restoreCancelled = false;
    let result: ReplayResult;
    try {
      result = await replayRun(save, {
        live: proxy,
        onReply: (being, text) => words.note(being, text),
        attach: (exp) => this.watch(exp),
        onProgress: (done, total) => {
          if (token === this.worldToken) this.port.post({ kind: 'restore-progress', done, total });
        },
        cancelled: () => token !== this.worldToken || this.restoreCancelled,
      });
    } catch (e) {
      result = { status: 'refused', expected: save.check, got: null, problems: [`the replay failed: ${e instanceof Error ? e.message : String(e)}`] };
    }
    if (token !== this.worldToken) return; // this world was dropped while it replayed
    this.restoring = false;
    if (result.status !== 'verified') {
      this.dispose();
      this.port.post({ kind: 'restore-result', result: result.status === 'cancelled' ? result : { status: 'refused', expected: result.expected, got: result.got, problems: result.problems } });
      return;
    }
    const exp = result.exp;
    this.journal = result.backend;
    for (const input of save.inputs) if (input.kind === 'person' && input.entry.action === 'enter') this.personBodies.add(input.entry.personId);
    const pid = [...exp.people][0];
    if (pid !== undefined) {
      const at = exp.world.getEntity(pid)!.components['Transform2D'] as { x: number; y: number };
      this.personId = pid;
      this.personAt = { x: at.x, y: at.y, px: at.x, py: at.y };
    }
    this.announce(exp);
    this.port.post({ kind: 'restore-result', result: { status: 'verified', tick: exp.tick, modelDriven: [...exp.conscious].sort((a, b) => a - b), liveModel: proxy !== null } });
  }

  private dispose(): void {
    this.worldToken++;
    this.restoring = false;
    this.backend?.abort();
    this.backend = null;
    this.journal = null;
    this.words = null;
    this.conversation = new CappedLog<ConversationLine>(CONVERSATION_RECORD_CAP);
    this.exp = null;
    this.running = false;
    this.tracks.clear();
    this.seenStructures.clear();
    this.structureQueue = [];
    this.sentNames.clear();
    this.nameQueue = [];
    this.sentInventories.clear();
    this.inventoryQueue = [];
    this.deathQueue = [];
    this.speechQueue = [];
    this.modelSpoken = new WeakSet();
    this.personBodies.clear();
    this.personId = null;
    this.personEventQueue = [];
    this.interactions = new InteractionRecord();
    this.decisions = new DecisionBook();
    this.sentStock.clear();
    this.nodeStockQueue = [];
    this.groundCursor = 0;
    this.groundResend = true;
    this.wildCount = 0;
    this.selectedId = null;
    this.pool.length = 0;
    this.stale = false;
  }

  // ── simulation ─────────────────────────────────────────────────────────────

  private advanceTicks(due: number): number {
    const exp = this.exp!;
    const started = this.now();
    let done = 0;
    while (done < due) {
      const chunk = Math.min(TICK_CHUNK, due - done);
      exp.advance(chunk);
      done += chunk;
      if (this.now() - started >= ADVANCE_BUDGET_MS) break; // the rest is dropped, not queued
    }
    return done;
  }

  /** Current positions become previous — the frames until the next advance interpolate across this step. */
  private rollTracks(): void {
    for (const t of this.tracks.values()) {
      t.px = t.x;
      t.py = t.y;
    }
    this.personAt.px = this.personAt.x;
    this.personAt.py = this.personAt.y;
  }

  /** Read tick-state into the tracks + the wildlife buffers. One pass, no allocation per being. */
  private snapshot(): void {
    const exp = this.exp!;
    const stamp = ++this.snapshotSeq;
    const tick = exp.tick;
    for (const a of exp.agentInfos()) {
      if (!a.alive) continue;
      const body = exp.agentBody(a.id);
      const age = body ? tick - body.birthTick : ADULT_AGE;
      const stage = age < ADULT_AGE ? STAGE_CHILD : age < ELDER_AGE ? STAGE_ADULT : STAGE_ELDER;
      let cond = 0;
      if (a.sick) cond |= COND_SICK;
      if (a.hungerCritical) cond |= COND_STARVING;

      let t = this.tracks.get(a.id);
      if (!t) {
        t = {
          x: a.x, y: a.y, px: a.x, py: a.y, heading: 0, act: ACT_IDLE, cond: 0, stage,
          hunger: 0, rest: 0, goal: GOAL_NONE, planAt: 0, planOf: 0, hurtUntil: 0, stamp,
        };
        this.tracks.set(a.id, t);
      } else {
        // Face the direction of travel; a being that barely moved keeps its heading.
        const dx = a.x - t.x;
        const dy = a.y - t.y;
        if (dx * dx + dy * dy > 0.0004) t.heading = Math.atan2(dx, dy);
        t.x = a.x;
        t.y = a.y;
      }
      if (t.hurtUntil > tick) cond |= COND_HURT;
      // Sleep beats the plan: a sleeping being's plan step is whatever it will
      // do when it wakes, and drawing that would be a lie about right now.
      const intent = body && body.plan.length > body.planStep ? body.plan[body.planStep] : undefined;
      t.act = a.sleeping ? ACT_RESTING : intent ? ACT_BY_INTENT[intent.kind] ?? ACT_IDLE : ACT_IDLE;
      t.cond = cond;
      t.stage = stage;
      t.hunger = need(body?.needs.hunger);
      t.rest = need(body?.needs.rest);
      // The goal is the plan step the engine is on — not the act. A being
      // WALKING is walking somewhere, and which of those it is is the question
      // "what is it doing?" was always standing in for.
      t.goal = intent ? GOAL_BY_INTENT[intent.kind] ?? GOAL_NONE : GOAL_NONE;
      t.planAt = body && body.plan.length > 0 ? Math.min(255, body.planStep + 1) : 0;
      t.planOf = body ? Math.min(255, body.plan.length) : 0;
      t.stamp = stamp;

      if (body && this.sentNames.get(a.id) !== body.name) {
        this.sentNames.set(a.id, body.name);
        if (this.nameQueue.length < CHANGE_QUEUE_CAP) this.nameQueue.push({ id: a.id, name: body.name });
      }
      if (body) this.queueInventory(a.id, body.inventory);
    }
    // The person's body: not a being (no track, never in the arrays), but its inventory travels the same way.
    if (this.personId !== null) {
      const body = exp.agentBody(this.personId);
      const at = exp.world.getEntity(this.personId)?.components['Transform2D'] as { x: number; y: number } | undefined;
      if (body && at) {
        this.personAt.x = at.x;
        this.personAt.y = at.y;
        this.queueInventory(this.personId, body.inventory);
      }
    }
    for (const [id, t] of this.tracks) {
      if (t.stamp !== stamp) {
        this.tracks.delete(id);
        this.sentNames.delete(id);
        this.sentInventories.delete(id);
      }
    }

    const animals = exp.animals();
    if (this.wildIds.length < animals.length) {
      const cap = Math.max(64, Math.ceil(animals.length * 1.5));
      this.wildIds = new Int32Array(cap);
      this.wildPos = new Float32Array(cap * 2);
      this.wildKind = new Uint8Array(cap);
    }
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i]!;
      this.wildIds[i] = a.id;
      this.wildPos[i * 2] = a.x;
      this.wildPos[i * 2 + 1] = a.y;
      this.wildKind[i] = this.animalKinds.codeOf(a.kind);
    }
    this.wildCount = animals.length;
  }

  /** Queue a body's items (kinds at zero left out) if they differ from what was last sent for it. */
  private queueInventory(id: number, inventory: Partial<Record<string, number>>): void {
    const items: Record<string, number> = {};
    for (const [kind, count] of Object.entries(inventory).sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      if (count) items[kind] = count;
    }
    const key = JSON.stringify(items);
    // Marked as sent only once queued, so a change dropped at the cap goes out with a later frame.
    if (this.sentInventories.get(id) !== key && this.inventoryQueue.length < CHANGE_QUEUE_CAP) {
      this.sentInventories.set(id, key);
      this.inventoryQueue.push({ id, items });
    }
  }

  /**
   * Enter, leave, or one act for the person's body. The run answers at once
   * whether it took the command (`person-answer`); whether the act then
   * succeeds is the run's to say, as an event (`personEvents`).
   */
  private personCommand(cmd: Extract<SimCommand, { kind: 'enter' | 'leave' | 'person' }>): void {
    const exp = this.exp;
    let answer: { accepted: boolean; reason?: string };
    if (!exp) {
      answer = { accepted: false, reason: 'no-world' };
    } else if (cmd.kind === 'enter') {
      const id = this.personId === null ? exp.embodyPerson({ x: cmd.x, y: cmd.y }) : null;
      if (id !== null) {
        const at = exp.world.getEntity(id)!.components['Transform2D'] as { x: number; y: number };
        this.personId = id;
        this.personBodies.add(id);
        this.personAt = { x: at.x, y: at.y, px: at.x, py: at.y };
      }
      answer = id !== null ? { accepted: true } : { accepted: false, reason: this.personId !== null ? 'already-in-the-world' : 'cannot-stand-there' };
    } else if (cmd.kind === 'leave') {
      const id = this.personId;
      answer = id !== null && exp.removePerson(id) ? { accepted: true } : { accepted: false, reason: 'not-in-the-world' };
      if (id !== null) this.sentInventories.delete(id);
      this.personId = null;
    } else {
      answer = this.personId === null ? { accepted: false, reason: 'not-in-the-world' } : exp.commandPerson(this.personId, cmd.intent);
    }
    this.port.post({ kind: 'person-answer', command: cmd.kind === 'person' ? cmd.intent.kind : cmd.kind, ...answer });
    // A paused world sends no frames on its own, so the change goes out now.
    if (exp && !this.running) {
      this.stale = true;
      this.capture(this.now());
      this.scanStocks();
      this.emitFrame(this.now());
    }
  }

  /**
   * A language model plans for this being from now on. Refused when the run was
   * built without a model (no key), for the person's body, and for a being that
   * is not alive. There is no way back within a run: the engine has none.
   */
  private mindCommand(id: number): void {
    const exp = this.exp;
    let answer: { accepted: boolean; reason?: string };
    if (!exp) answer = { accepted: false, reason: 'no-world' };
    else if (!this.backend) answer = { accepted: false, reason: 'no-model-in-this-run' };
    else if (exp.people.has(id)) answer = { accepted: false, reason: 'that-is-your-body' };
    else if (exp.conscious.has(id)) answer = { accepted: false, reason: 'already-model-driven' };
    else answer = exp.makeConscious(id) ? { accepted: true } : { accepted: false, reason: 'not-alive' };
    this.port.post({ kind: 'mind-answer', id, ...answer });
    if (answer.accepted) this.emitStats();
  }

  /** Every living being's mind (the person's body has none of its own). */
  private mindRows(exp: Experiment): MindRow[] {
    const rows: MindRow[] = [];
    for (const id of exp.agentIds) {
      if (exp.people.has(id) || !exp.agentBody(id)?.alive) continue;
      const model = exp.conscious.has(id);
      rows.push({
        id,
        model,
        thinkEvery: exp.thinkEvery(id) ?? 0,
        thinking: model && exp.thinkPending(id),
        thought: model ? (exp.lastThought.get(id) ?? null) : null,
      });
    }
    return rows;
  }

  /**
   * Decide, as it is spoken, whether an utterance is words the speaker's
   * language model wrote; the feed and the frame both read the answer later.
   */
  private classifySpeech(exp: Experiment, e: SimEvent): void {
    const text = (e.payload['utterance'] as { text?: unknown } | undefined)?.text;
    if (typeof text === 'string' && this.words && exp.conscious.has(e.actorId) && this.words.take(e.actorId, text)) {
      this.modelSpoken.add(e);
    }
  }

  /** One utterance into the run's transcript for export, labelled as the feed labels it. */
  private recordLine(exp: Experiment, e: SimEvent): void {
    const utt = e.payload['utterance'] as { speechAct?: string; text?: string; targetId?: number } | undefined;
    const source: ConversationLine['source'] =
      e.actorId === OUTSIDE_SPEAKER_ID ? 'person (outside the run)' : exp.people.has(e.actorId) ? 'person (body in the run)' : this.byModel(e) ? 'model' : 'built-in policy';
    const hearers = exp.hearersOf(e).sort((a, b) => a.distance - b.distance || a.id - b.id);
    this.conversation.add({
      tick: e.tick,
      day: Math.floor(e.tick / TICKS_PER_DAY) + 1,
      speakerId: e.actorId,
      source,
      speechAct: utt?.speechAct ?? 'unknown',
      targetId: typeof utt?.targetId === 'number' ? utt.targetId : null,
      words: typeof utt?.text === 'string' && utt.text.length > 0 ? utt.text : null,
      hearers: hearers.map((h) => ({ id: h.id, distance: Math.round(h.distance * 10) / 10, ...(h.person ? { person: true as const } : {}) })),
    });
  }

  /** Whether a being's utterance was words its language model wrote (`classifySpeech`). */
  private byModel(e: SimEvent): boolean {
    return this.modelSpoken.has(e);
  }

  /** One event by or aimed at the person's body, in words, for the frame. */
  private queuePersonEvent(exp: Experiment, e: SimEvent, pid: number): void {
    if (this.personEventQueue.length >= CHANGE_QUEUE_CAP) return;
    const byYou = e.actorId === pid;
    const otherId = byYou ? e.targetIds.find((id) => exp.agentBody(id) !== undefined) ?? null : e.actorId;
    this.personEventQueue.push({ tick: e.tick, type: e.type, byYou, text: personPhrase(e), otherId });
  }

  /** Resource-node stocks that changed since they were last sent (only nodes the world message listed). */
  private scanStocks(): void {
    const exp = this.exp;
    if (!exp) return;
    for (const n of exp.resourceNodes()) {
      const sent = this.sentStock.get(n.id);
      const stock = stockOnWire(n.stock);
      if (sent === undefined || sent === stock) continue;
      if (this.nodeStockQueue.length >= CHANGE_QUEUE_CAP) break;
      this.sentStock.set(n.id, stock);
      this.nodeStockQueue.push({ id: n.id, stock });
    }
  }

  private scanStructures(): void {
    const exp = this.exp;
    if (!exp) return;
    for (const s of exp.structures()) {
      if (this.seenStructures.has(s.id)) continue;
      this.seenStructures.add(s.id);
      this.structureQueue.push({ id: s.id, x: s.x, y: s.y, kind: s.kind, builtBy: s.builtBy });
    }
  }

  // ── emission ───────────────────────────────────────────────────────────────

  /** 0..1 progress from the previous tick-state toward the current one. */
  private frameProgress(now: number): number {
    if (this.stepDurationMs <= 0) return 1;
    return Math.min(1, (now - this.stepWall) / this.stepDurationMs);
  }

  private takeArrays(beings: number, wildlife: number): FrameArrays {
    for (let i = this.pool.length - 1; i >= 0; i--) {
      const a = this.pool[i]!;
      if (isDetached(a)) {
        this.pool.splice(i, 1);
        continue;
      }
      if (beingCapacity(a) >= beings && wildlifeCapacity(a) >= wildlife) {
        this.pool.splice(i, 1);
        return a;
      }
    }
    return allocFrameArrays(Math.max(64, Math.ceil(beings * 1.5)), Math.max(64, Math.ceil(wildlife * 1.5)));
  }

  private emitFrame(now: number): void {
    const exp = this.exp;
    if (!exp) return;
    this.lastFrame = now;
    const alive = this.tracks.size;
    const arrays = this.takeArrays(alive, this.wildCount);
    const t = this.frameProgress(now);
    let i = 0;
    const cap = beingCapacity(arrays);
    for (const [id, track] of this.tracks) {
      if (i >= cap) break; // impossible: the arrays were sized for this population
      arrays.ids[i] = id;
      arrays.pos[i * 2] = track.px + (track.x - track.px) * t;
      arrays.pos[i * 2 + 1] = track.py + (track.y - track.py) * t;
      arrays.heading[i] = track.heading;
      arrays.act[i] = track.act;
      arrays.cond[i] = track.cond;
      arrays.stage[i] = track.stage;
      arrays.hunger[i] = track.hunger;
      arrays.rest[i] = track.rest;
      arrays.goal[i] = track.goal;
      arrays.planAt[i] = track.planAt;
      arrays.planOf[i] = track.planOf;
      i++;
    }
    const wild = Math.min(this.wildCount, wildlifeCapacity(arrays));
    arrays.wildIds.set(this.wildIds.subarray(0, wild));
    arrays.wildPos.set(this.wildPos.subarray(0, wild * 2));
    arrays.wildKind.set(this.wildKind.subarray(0, wild));

    const structures = this.structureQueue;
    this.structureQueue = [];
    const names = this.nameQueue;
    this.nameQueue = [];
    const inventories = this.inventoryQueue;
    this.inventoryQueue = [];
    const deaths = this.deathQueue;
    this.deathQueue = [];
    const speech = this.speechQueue;
    this.speechQueue = [];
    const personEvents = this.personEventQueue;
    this.personEventQueue = [];
    const nodeStock = this.nodeStockQueue;
    this.nodeStockQueue = [];
    const groundAll = this.groundResend;
    this.groundResend = false;
    const changes = exp.groundChangesSince(this.groundCursor);
    this.groundCursor = changes.cursor;
    const ground: GroundCellWire[] = (groundAll ? exp.groundEdits() : changes.cells).map((c) => ({ x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] }));
    const person = this.personFrame(exp, t);
    this.port.post(
      {
        kind: 'frame',
        tick: exp.tick,
        day: exp.day(),
        beings: i,
        beingsAlive: alive,
        wildlife: wild,
        wildlifeTotal: this.wildCount,
        animalKinds: this.animalKinds.drain(),
        structures,
        names,
        inventories,
        deaths,
        speech,
        person,
        personEvents,
        nodeStock,
        ground,
        groundAll,
        daylight: daylightAt(exp.tick),
        arrays,
      },
      frameBuffers(arrays),
    );
  }

  /** The person's body as this frame shows it (position interpolated like a being's), or null. */
  private personFrame(exp: Experiment, t: number): PersonFrame | null {
    const id = this.personId;
    const body = id === null ? undefined : exp.agentBody(id);
    if (id === null || !body) return null;
    const p = this.personAt;
    const intent = body.plan.length > body.planStep ? body.plan[body.planStep] : undefined;
    const doing = !body.alive ? null : body.sleepingUntil > exp.tick ? 'sleeping' : intent ? goalWord(GOAL_BY_INTENT[intent.kind] ?? GOAL_NONE) : null;
    const seen = exp.seenBy(id).sort((a, b) => a.distance - b.distance || a.id - b.id);
    return {
      id,
      x: p.px + (p.x - p.px) * t,
      y: p.py + (p.y - p.py) * t,
      alive: body.alive,
      hunger: tenth(body.needs.hunger),
      rest: tenth(body.needs.rest),
      safety: tenth(body.needs.safety),
      social: tenth(body.needs.socialConnection),
      health: tenth(body.health),
      sick: body.sickUntil > exp.tick,
      doing,
      seenBy: seen.slice(0, SPEECH_HEARERS_CAP).map((h) => ({ id: h.id, distance: tenth(h.distance) })),
      seenByTotal: seen.length,
    };
  }

  /**
   * How fast the world is really running, as a multiple of 1×.
   *
   * Two things keep this honest and still. The window is long — a second and a
   * half — because the sim runs in bursts (a 16 ms budget, then whatever the
   * frame and stats work costs), so a short window measures the burst rather
   * than the rate. And successive windows are smoothed, because the read-out is
   * a label a person is reading: a number that is right on average and steady
   * is more truthful to them than one that is exactly right for 400 ms at a
   * time and never legible. Both are lags, not lies — a sustained change in
   * speed reaches the label within a couple of seconds.
   */
  private updateAchieved(now: number): void {
    if (!this.running) {
      this.achievedMult = 0;
      return;
    }
    const elapsed = now - this.rateWindowStart;
    if (elapsed < RATE_WINDOW_MS) return;
    const measured = (this.rateTicks * 1000) / elapsed / TICKS_PER_SECOND_AT_1X;
    this.achievedMult = this.achievedMult === 0 ? measured : this.achievedMult + (measured - this.achievedMult) * RATE_SMOOTHING;
    this.rateTicks = 0;
    this.rateWindowStart = now;
  }

  private emitStats(): void {
    const exp = this.exp;
    if (!exp) return;
    this.lastStats = this.now();
    this.updateAchieved(this.lastStats);
    const produced = exp.eventCount - this.lastEventCount;
    this.lastEventCount = exp.eventCount;
    const newFeed: FeedItem[] = [];
    const scanned = Math.min(produced, VISUAL_EVENT_CAP);
    if (scanned > 0) {
      const events = exp.recentEvents(scanned);
      this.collectVisualEvents(events);
      for (let i = Math.max(0, events.length - FEED_CAP); i < events.length; i++) {
        newFeed.push(this.feedItem(exp, events[i]!));
      }
    }
    this.port.post({
      kind: 'stats',
      tick: exp.tick,
      day: exp.day(),
      alive: exp.aliveCount(),
      total: exp.agentIds.length,
      knowledge: exp.totalKnowledge(),
      exchanges: exp.exchangeCount,
      conflicts: exp.conflictCount,
      sickness: exp.sicknessCount,
      shares: exp.shareCount,
      seedPlants: exp.seedPlantCount,
      sprouts: exp.sproutCount,
      builds: exp.buildCount,
      backend: exp.backendLabel,
      deaths: Object.values(exp.deathsByCause).reduce((a, b) => a + b, 0),
      pending: exp.cognitionPending(),
      requestedMult: this.speedMult,
      achievedMult: Math.round(this.achievedMult * 10) / 10,
      ticksDropped: this.ticksDropped,
      newFeed,
      minds: this.mindRows(exp),
    });
  }

  /**
   * The events the world view draws rather than prints: a death leaves a mark,
   * and violence shows on the body it landed on for a while afterwards.
   * Utterances are queued as they happen instead (`queueSpeech`).
   *
   * Collected only while something is drawing — on another tab these would be
   * a queue of transients nobody will ever see.
   */
  private collectVisualEvents(events: SimEvent[]): void {
    for (const e of events) {
      switch (e.type) {
        case 'AgentDied':
          if (this.framesOn && this.deathQueue.length < CHANGE_QUEUE_CAP) {
            this.deathQueue.push({ id: e.actorId, x: e.x, y: e.y });
          }
          break;
        case 'WasAttacked':
        case 'AttackedByPredator': {
          const t = this.tracks.get(e.actorId);
          if (t) t.hurtUntil = e.tick + HURT_TICKS;
          break;
        }
        default:
          break;
      }
    }
  }

  /**
   * One utterance for the frame: who said what, and who heard it — the living
   * beings the run's perception put in earshot when it was said, nearest first.
   */
  private queueSpeech(exp: Experiment, e: SimEvent): void {
    if (!this.framesOn || this.speechQueue.length >= CHANGE_QUEUE_CAP) return;
    const addressed = e.targetIds.length > 0 ? this.tracks.get(e.targetIds[0]!) : undefined;
    const utt = e.payload['utterance'] as { speechAct?: string; text?: string } | undefined;
    const hearers = exp.hearersOf(e).sort((a, b) => a.distance - b.distance || a.id - b.id);
    const text = typeof utt?.text === 'string' && utt.text.length > 0 ? utt.text : undefined;
    this.speechQueue.push({
      id: e.actorId,
      ...(exp.people.has(e.actorId) ? { byPersonBody: true as const } : {}),
      x: e.x,
      y: e.y,
      to: addressed ? { x: addressed.x, y: addressed.y } : null,
      tick: e.tick,
      speaker: e.actorId === OUTSIDE_SPEAKER_ID ? 'person' : e.actorId,
      speechAct: utt?.speechAct ?? 'unknown',
      text: text ?? null,
      ...(this.byModel(e) ? { byModel: true as const } : {}),
      hearers: hearers.slice(0, SPEECH_HEARERS_CAP).map((h) => ({
        id: h.id,
        distance: Math.round(h.distance * 10) / 10,
        ...(h.person ? { person: true as const } : {}),
      })),
      hearersTotal: hearers.length,
    });
  }

  private feedItem(exp: Experiment, e: SimEvent): FeedItem {
    const seq = ++this.feedSeq;
    const day = Math.floor(e.tick / TICKS_PER_DAY) + 1;
    const utt = e.payload['utterance'] as { text?: string } | undefined;
    if (e.type === 'UtteranceSpoken' && utt?.text) {
      const who = e.actorId === OUTSIDE_SPEAKER_ID ? 'you (outside the run)' : exp.people.has(e.actorId) ? YOUR_BODY : exp.nameOf(e.actorId);
      const byPerson = e.actorId === OUTSIDE_SPEAKER_ID || exp.people.has(e.actorId);
      const source = byPerson ? {} : { source: this.byModel(e) ? ('model' as const) : ('policy' as const) };
      return { seq, day, kind: 'speech', who, whoId: e.actorId, text: utt.text, ...source };
    }
    const who = exp.people.has(e.actorId) ? YOUR_BODY : exp.nameOf(e.actorId);
    return { seq, day, kind: 'event', who, whoId: e.actorId, text: eventPhrase(e.type, e.payload) };
  }

  /** The engine's detail, with the person's body's words marked as theirs (`AgentDetail.told`). */
  private detailOf(exp: Experiment, id: number): AgentDetail | null {
    const d = exp.agentDetail(id);
    if (!d) return null;
    return { ...d, told: d.told.map((t) => (this.personBodies.has(t.speakerId) ? { ...t, byYourBody: true as const } : t)) };
  }

  private emitDetail(): void {
    const exp = this.exp;
    if (!exp) return;
    this.lastDetail = this.now();
    const id = this.selectedId;
    this.port.post({ kind: 'detail', id: id ?? -1, detail: id === null ? null : this.detailOf(exp, id) });
  }

  /**
   * Who this being is bound to: parents, children and siblings from the birth
   * record, and the living beings it feels closest to from its own
   * relationships. Relationships are a mind's private ledger, so only the
   * being's own view of them is reported — never a mutual score.
   */
  private ties(exp: Experiment, id: number): TiesReport {
    const kin: number[] = [];
    const addKin = (other: number): void => {
      if (other !== id && !kin.includes(other) && this.tracks.has(other)) kin.push(other);
    };
    const parentsOf = new Map<number, [number, number]>();
    for (const birth of exp.births) parentsOf.set(birth.child, birth.parents);
    const mine = parentsOf.get(id);
    for (const birth of exp.births) {
      if (birth.child === id) {
        addKin(birth.parents[0]);
        addKin(birth.parents[1]);
      } else if (birth.parents[0] === id || birth.parents[1] === id) {
        addKin(birth.child);
      } else if (mine && (birth.parents[0] === mine[0] || birth.parents[1] === mine[1])) {
        addKin(birth.child); // a sibling
      }
    }

    const bonded: number[] = [];
    const mind = exp.minds.get(id);
    if (mind) {
      const scored: { id: number; score: number }[] = [];
      for (const [other, r] of mind.relationships.asMap()) {
        if (other === id || !this.tracks.has(other)) continue;
        const score = r.trust + r.friendship - r.fear;
        if (score > BOND_THRESHOLD) scored.push({ id: other, score });
      }
      scored.sort((a, b) => (b.score === a.score ? a.id - b.id : b.score - a.score));
      for (const s of scored.slice(0, BOND_LIMIT)) bonded.push(s.id);
    }
    return { id, kin, bonded };
  }

  /**
   * One body for the inspector, as the run holds it now: its mind's goals, the
   * plan its body holds and the step it is on, its latest decision records, its
   * interactions, and one page of its own memory stream (newest first, from
   * `memoryOffset`). Read here, in the worker, from the run's own objects.
   */
  private inspect(exp: Experiment, id: number, memoryOffset: number): InspectionWire | null {
    const body = exp.agentBody(id);
    if (!body) return null;
    const mind = exp.minds.get(id);
    let memories: InspectionWire['memories'] = null;
    if (mind) {
      const offset = Number.isInteger(memoryOffset) && memoryOffset > 0 ? memoryOffset : 0;
      const newestFirst = mind.memory.all().reverse(); // `all` is a fresh array in id (formation) order
      const page = newestFirst.slice(offset, offset + MEMORY_PAGE);
      memories = {
        held: newestFirst.length,
        formed: mind.memory.totalCount,
        capacity: mind.memory.capacity,
        offset,
        page: page.map((m) => ({
          id: m.id,
          tick: m.tick,
          type: m.type,
          origin: m.origin,
          toldBy: m.toldBy ?? null,
          ...(m.toldBy !== undefined && this.personBodies.has(m.toldBy) ? { byYourBody: true as const } : {}),
          objectKind: m.objectKind ?? null,
          importance: m.importance,
          words: typeof m.utterance?.text === 'string' ? m.utterance.text : null,
        })),
      };
    }
    return {
      id,
      tick: exp.tick,
      person: exp.people.has(id),
      alive: body.alive,
      modelDriven: exp.conscious.has(id),
      goals: mind ? mind.goals.map((g) => ({ id: g.id, description: g.description, need: g.need ?? null })) : null,
      plan: {
        steps: body.plan.map((step) => {
          const { utterance, ...args } = step;
          return utterance ? { ...args, utterance: { speechAct: utterance.speechAct, targetId: utterance.targetId ?? null, text: utterance.text ?? null } } : { ...args };
        }),
        step: body.planStep,
        done: body.planDone,
      },
      decisions: this.decisions.forBody(id),
      interactions: {
        counts: this.interactions.countsFor(id),
        recent: this.interactions.recentFor(id, INTERACTIONS_SHOWN),
        recordSize: this.interactions.size,
        recordCap: this.interactions.cap,
        recordDropped: this.interactions.dropped,
      },
      memories,
    };
  }

  private answer(reqId: number, request: QueryRequest): void {
    const exp = this.exp;
    if (!exp) {
      this.port.post({ kind: 'query-failed', reqId, message: 'NO_WORLD' });
      return;
    }
    switch (request.name) {
      case 'detail':
        this.port.post({ kind: 'query-result', reqId, name: 'detail', result: this.detailOf(exp, request.id) });
        break;
      case 'ties':
        this.port.post({ kind: 'query-result', reqId, name: 'ties', result: this.ties(exp, request.id) });
        break;
      case 'inspect':
        this.port.post({ kind: 'query-result', reqId, name: 'inspect', result: this.inspect(exp, request.id, request.memoryOffset) });
        break;
      case 'analysis':
        this.port.post({ kind: 'query-result', reqId, name: 'analysis', result: exp.analysis() });
        break;
      case 'society':
        this.port.post({ kind: 'query-result', reqId, name: 'society', result: exp.society() });
        break;
      case 'culture':
        this.port.post({ kind: 'query-result', reqId, name: 'culture', result: { culture: exp.culture(), myth: exp.myth() } });
        break;
      case 'discovery':
        this.port.post({ kind: 'query-result', reqId, name: 'discovery', result: discoveryWire(exp, request.reveal) });
        break;
      case 'save':
        void this.saveRun(exp, reqId, request.host);
        break;
      case 'export':
        this.port.post({ kind: 'query-result', reqId, name: 'export', result: { files: this.exportFiles(exp, request.reveal, request.host) } });
        break;
    }
  }

  /** Pause, let any model think in flight land (it lands at this tick), then write the save. */
  private async saveRun(exp: Experiment, reqId: number, host: string): Promise<void> {
    this.running = false;
    this.emitStats();
    const settled = await exp.settleCognition(SAVE_SETTLE_MS);
    if (exp !== this.exp) {
      this.port.post({ kind: 'query-failed', reqId, message: 'NO_WORLD' });
      return;
    }
    let result: QueryResults['save'];
    if (!settled) {
      result = { ok: false, reason: `a model think did not land within ${SAVE_SETTLE_MS / 1000} s; try again` };
    } else {
      try {
        const save = buildRunSave(exp, this.journal, host);
        result = { ok: true, content: JSON.stringify(save), tick: save.tick };
      } catch (e) {
        result = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
    }
    this.port.post({ kind: 'query-result', reqId, name: 'save', result });
  }

  /**
   * The run's experimental data as plain files, each named and described in the
   * manifest. The hidden table of the unknown materials goes ONLY in its own file
   * and only when `reveal`; every other file is built without it.
   */
  private exportFiles(exp: Experiment, reveal: boolean, host: string): ExportFile[] {
    const jsonl = (rows: readonly unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length > 0 ? '\n' : '');
    const files: ExportFile[] = [];
    const described: { name: string; what: string; entries: number; cap?: number; dropped?: number }[] = [];
    const add = (name: string, what: string, content: string, entries: number, capped?: { cap: number; dropped: number }): void => {
      files.push({ name, content });
      described.push({ name, what, entries, ...(capped ?? {}) });
    };
    const decisions = this.decisions.everyRecord;
    add('decisions.jsonl', 'One decision record per line: every plan handed to a body (built-in policy, model, policy after a model failure, or the person), with the needs, goals and plan at that moment. Oldest first.', jsonl(decisions.all()), decisions.size, { cap: decisions.cap, dropped: decisions.dropped });
    const interactions = this.interactions.all();
    add('interactions.jsonl', 'One physical act or refusal per line (Gather, Dig, Place, Eat, Give, …), with the engine\'s reason when refused. Oldest first.', jsonl(interactions), interactions.length, { cap: this.interactions.cap, dropped: this.interactions.dropped });
    const lines = this.conversation;
    add('conversation.jsonl', 'One utterance per line: tick, speaker, who was in earshot, the words, and who produced them (model, built-in policy, or the person) as the lab labels them.', jsonl(lines.all()), lines.size, { cap: lines.cap, dropped: lines.dropped });
    const ground = exp.groundEdits().map((c) => ({ x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] }));
    const grid = exp.groundGrid;
    add('ground-edits.jsonl', `One edited ground cell per line, as it is now: cell indices x, y (${grid ? `cell ${grid.cellSize} m, block ${grid.blockHeight} m` : 'no shared ground'}), blocks dug, blocks placed bottom first.`, jsonl(ground), ground.length);
    const personLog = exp.personLog();
    add('person-log.jsonl', 'Every enter, leave and command of the person\'s body, in order, with ticks and whether the run accepted the command.', jsonl(personLog), personLog.length);
    const beings = this.beingsNow(exp);
    add('beings.json', 'Every body now in the run (beings and the person\'s body): alive, model-driven, needs, health, inventory, knowledge rules with status and origin, testimony, and things told in words.', JSON.stringify(beings, null, 1), beings.length);
    const report = discoveryWire(exp, false);
    let hiddenTable = 'this run has no unknown materials';
    if (report) {
      add('discovery.json', 'The discovery report of the unknown materials without the hidden table: per body and material what it gathered, ate and suffered, the rules it holds and what it was told.', JSON.stringify(report, null, 1), report.rows.length);
      if (reveal) {
        const full = discoveryWire(exp, true)!;
        add(HIDDEN_TABLE_FILE, 'RESEARCHER ONLY: the discovery report with the hidden table (each material\'s effect when eaten) and each rule graded against it.', JSON.stringify(full, null, 1), full.materials.length);
        hiddenTable = `included only in ${HIDDEN_TABLE_FILE} (the reveal control was on at export)`;
      } else {
        hiddenTable = 'withheld: the reveal control was off at export, so no file contains it';
      }
    }
    const calls = this.journal?.calls ?? null;
    const manifest = {
      format: 'yggdrasil-run-export',
      version: 1,
      writtenBy: host,
      engineVersion: ENGINE_VERSION,
      run: {
        seed: exp.seed,
        options: exp.createdOptions(),
        model: exp.backendLabel === 'reflex' ? null : exp.backendLabel,
        ticksCovered: { from: 0, to: exp.tick },
        day: exp.day(),
        fingerprintAtExport: saveCheckOf(exp),
      },
      modelCalls: calls
        ? `${calls.length} model request(s) were sent from this run to the lab's call guard (${calls.filter((c) => c.reply !== undefined).length} came back with a reply). The prompts and replies are in the lab's call log, not here.`
        : exp.backendLabel === 'reflex'
          ? 'this run was built without a model: no model calls'
          : 'not recorded here',
      hiddenTable,
      files: described,
    };
    files.unshift({ name: 'manifest.json', content: JSON.stringify(manifest, null, 1) });
    return files;
  }

  /** Every body in the run now, for export. */
  private beingsNow(exp: Experiment): unknown[] {
    const ids = [...exp.agentIds, ...[...this.personBodies].filter((id) => exp.agentBody(id) !== undefined)];
    return ids.map((id) => {
      const body = exp.agentBody(id)!;
      const mind = exp.minds.get(id);
      const knowledge = mind
        ? mind.knowledge.all().map((k) => ({
            statement: k.statement,
            ruleKey: k.ruleKey,
            status: k.status,
            origin: k.origin,
            confidence: k.confidence,
            evidenceCount: k.evidenceCount,
            contradictionCount: k.contradictionCount,
            testimonyFrom: k.testimonyFrom ?? null,
          }))
        : null;
      const inventory: Record<string, number> = {};
      for (const [kind, count] of Object.entries(body.inventory)) if (count) inventory[kind] = count;
      return {
        id,
        person: this.personBodies.has(id),
        alive: body.alive,
        modelDriven: exp.conscious.has(id),
        needs: { ...body.needs },
        health: body.health,
        inventory,
        knowledge,
        testimony: knowledge ? knowledge.filter((k) => k.origin === 'testimony') : null,
        toldInWords: mind ? mind.told() : null,
      };
    });
  }
}

/** How long a save waits for model thinks in flight to land. */
const SAVE_SETTLE_MS = 30_000;
/** The only export file that may hold the hidden table of the unknown materials. */
export const HIDDEN_TABLE_FILE = 'HIDDEN-TABLE.researcher-only.json';

/**
 * Both lab scenarios — classic and continent — are the forager continent, and
 * the lab's runs share one ground, so the forager-with-ground adapter is the one
 * the engine will compose prompts from — with the unknown materials' names added
 * when the run has them (the same function the engine's scenario uses, so the id
 * main is sent names this run's world). When the lab offers a second world this
 * must come from that run's own scenario.
 */
function edgesFor(unknownSeed: string | null): WorldEdges {
  return unknownSeed === null ? foragerGroundEdges : unknownMaterialsEdges(foragerGroundEdges, unknownSeed);
}

/**
 * The engine's discovery report for the tab. Unless `reveal`, everything taken
 * from the hidden table — each material's effect and each rule's grade — is left
 * out here, in the worker, so it never reaches the page.
 */
export function discoveryWire(exp: Experiment, reveal: boolean): DiscoveryWire | null {
  const report = exp.discoveryReport();
  if (!report) return null;
  return {
    materials: report.materials.map((m) => ({ name: m.name, source: m.source, nodes: m.nodes, ...(reveal ? { effect: { ...m.effect } } : {}) })),
    rows: report.rows.map((r) => ({
      id: r.id,
      person: r.person,
      material: r.material,
      gathered: r.gathered,
      eaten: r.eaten,
      sickened: r.sickened,
      hungerChange: r.hungerChange,
      rules: r.rules.map((k) => {
        const { truth, ...rest } = k;
        return reveal ? { ...rest, truth } : { ...rest };
      }),
      toldInWords: r.toldInWords.map((t) => ({ ...t })),
    })),
  };
}
