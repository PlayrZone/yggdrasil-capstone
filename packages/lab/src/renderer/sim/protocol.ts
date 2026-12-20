/**
 * The UI ⇄ sim-worker wire protocol.
 *
 * Pure data and buffer bookkeeping: no DOM, no Worker, no engine *value*
 * import (types only, erased at build time). Both sides and the Node tests
 * share this one definition of the wire.
 *
 * Versioned because the UI bundle and the worker bundle are separate chunks
 * that could, in a bad build, be paired at different ages: the worker announces
 * its version and the client refuses anything else, loudly.
 *
 * Shape of the traffic:
 *  - per-frame world state travels as transferable typed arrays, recycled by
 *    the UI (see `ack`) so a running world allocates nothing per frame;
 *  - things that only change occasionally (structures, resource nodes, the
 *    animal-kind table) travel as change sets, never as full re-sends;
 *  - everything expensive (agent detail, analysis, society, culture) is
 *    request/response by `reqId`, computed in the worker, asked for only when
 *    something is actually looking at it.
 *
 * Not on this wire: reports and the shared activity feed. Those are files in
 * the lab home and reach the renderer over the preload IPC bridge; the sim
 * worker never sees them.
 */

import type { Experiment } from '@yggdrasil/engine';
import type {
  Archetype,
  BeliefAccuracy,
  BeliefCluster,
  CultureReport,
  DecisionGoal,
  DecisionRecord,
  MythReport,
  SaveCheck,
  SocietyReport,
} from '@yggdrasil/engine';
import type { ActCount, Interaction } from './inspection.js';

export const PROTOCOL_VERSION = 9;

/**
 * Whether the lab's runs walk by the ground (engine `groundMovement`: height and
 * body limits, docs/unified-lab/MOVEMENT-2026-12-19.md). The one switch: the
 * worker creates its runs with it, and the Voxel World caption says which rule holds.
 */
export const LAB_GROUND_MOVEMENT = true;

/**
 * What a being is DOING — the activity axis. Drawn as a shape (a glyph over the
 * head plus how the body moves), never as a hue, so it survives colour-blind
 * viewing and a greyscale print.
 *
 * `IDLE` and `WALKING` deliberately carry no glyph: they are the resting state
 * of the world, and a world where every being wears a badge is unreadable.
 */
export const ACT_IDLE = 0;
export const ACT_WALKING = 1;
export const ACT_RESTING = 2;
export const ACT_EATING = 3;
export const ACT_DRINKING = 4;
/** Gathering, digging, crafting, building, storing — making and taking. */
export const ACT_WORKING = 5;
/** Fleeing or fighting: the being is in danger or causing it. */
export const ACT_DANGER = 6;
/** Speaking, giving, following — acts aimed at another being. */
export const ACT_SOCIAL = 7;
export const ACT_COUNT = 8;

/**
 * How a being IS — the condition axis, a bitfield. Carried by hue *and* by a
 * glyph, so hue is never the only channel. Never red-vs-green.
 */
export const COND_SICK = 1;
export const COND_STARVING = 2;
/** Violence landed on this being recently. */
export const COND_HURT = 4;

/** Life stage — drawn as body form and height. Thresholds mirror the engine's own maturity rule. */
export const STAGE_CHILD = 0;
export const STAGE_ADULT = 1;
export const STAGE_ELDER = 2;

/** Kind codes ride in a Uint8; 255 is the "more kinds than fit" bucket. */
export const KIND_UNKNOWN = 255;
const MAX_KINDS = 255;

/**
 * What a being is TRYING to do — the engine's own plan step, by code.
 *
 * The activity lane says what it is doing this instant; this says what that is
 * *for*. A being walking to a berry bush and a being walking home read the same
 * in any picture and are answers to different questions, and "what is its
 * goal?" is one of the first things anyone asks of an agent-based model.
 *
 * The order is the wire; append only. `GOAL_NONE` is a being with no plan left
 * — the one honest answer when the engine has none, and never a guess.
 */
export const GOAL_WORDS: readonly string[] = [
  'move to', 'gather', 'dig', 'eat', 'drink', 'sleep', 'build', 'store',
  'take from store', 'give', 'attack', 'craft', 'speak', 'follow', 'flee', 'idle',
  'place',
];
export const GOAL_NONE = 255;

export function goalWord(code: number): string | null {
  return GOAL_WORDS[code] ?? null;
}

type EngineAgentDetail = NonNullable<ReturnType<Experiment['agentDetail']>>;

/**
 * The inspector's view of one being — the engine's own shape, with one mark
 * added: a told thing whose speaker was the person's body in this run carries
 * `byYourBody`, so it is shown as the person's words and not a being's.
 */
export type AgentDetail = Omit<EngineAgentDetail, 'told'> & {
  told: (EngineAgentDetail['told'][number] & { byYourBody?: true })[];
};

/** Memories one `inspect` answer carries, newest first, from the asked offset. */
export const MEMORY_PAGE = 25;
/** Recent interactions one `inspect` answer carries, newest first. */
export const INTERACTIONS_SHOWN = 30;

/** One memory as the being's own stream holds it (`MemoryRecord`), for the inspector. */
export interface MemoryWire {
  id: number;
  tick: number;
  type: string;
  /** The engine's origin: 'experience' (its own), 'observation' (it saw it) or 'testimony'. */
  origin: string;
  /** Who said the words it heard, when it heard words; -1 is the person outside the run, 0 an idea given from outside. */
  toldBy: number | null;
  /** The speaker was the person's body in this run. */
  byYourBody?: true;
  objectKind: string | null;
  /** The engine's importance (salience) for the memory. */
  importance: number;
  /** Words it heard, when there were any. */
  words: string | null;
}

/**
 * Everything the inspector shows beyond `AgentDetail`, for one body, read in
 * the worker when asked. `goals` and `memories` are null for a body with no
 * mind (the person's): it has none, which is not the same as an empty list.
 */
export interface InspectionWire {
  id: number;
  tick: number;
  /** This is the person's body. */
  person: boolean;
  alive: boolean;
  modelDriven: boolean;
  goals: DecisionGoal[] | null;
  /** The plan the body holds now and the step it is on (`planStep`). */
  plan: { steps: Record<string, unknown>[]; step: number; done: boolean };
  /** Its latest decision records (`Experiment.onDecision`), newest first, and how many it has had since the lab started listening. */
  decisions: { total: number; recent: DecisionRecord[] };
  interactions: {
    /** Successes and failures by act over the whole run (never capped). */
    counts: ActCount[];
    /** Its newest held entries, newest first. */
    recent: Interaction[];
    /** The whole run's record: entries held, its cap, and entries dropped at the cap. */
    recordSize: number;
    recordCap: number;
    recordDropped: number;
  };
  memories: { held: number; formed: number; capacity: number; offset: number; page: MemoryWire[] } | null;
}

export interface AnalysisSnapshot {
  diffusion: BeliefCluster[];
  accuracy: BeliefAccuracy;
  archetypes: { archetype: Archetype; count: number }[];
  cultureCount: number;
}

export interface FeedItem {
  /**
   * Monotonic id for the line. The feed is a sliding window, so React needs a
   * key that belongs to the line rather than to its position — an index key
   * makes every update rewrite every row (and, on this markup, eventually
   * corrupts the DOM: see LiveFeed).
   */
  seq: number;
  /** Sim day the line happened on — resolved here so the UI needs no tick maths. */
  day: number;
  kind: 'speech' | 'event';
  /** The engine's own name field for the actor — an id wearing a word, usually. */
  who: string;
  /**
   * The actor's id, so the renderer can call this being exactly what the world
   * view calls it. Round one printed the engine's `Gahallian #1972` in the feed
   * beside a world that said Ashiden, and the two were the same being.
   */
  whoId: number;
  text: string;
  /**
   * Speech by a being only (absent for the person): `model` when a language
   * model wrote the words for it (`SpeechEvent.byModel`), `policy` when they
   * are the built-in policy's line.
   */
  source?: 'model' | 'policy';
}

/**
 * One living being's mind, as the stats carry it: whether a language model
 * plans for it, its think cadence in run ticks (one model call per this many,
 * per think), whether a model think is pending now, and the last thought its
 * model wrote (null: none yet, or a built-in-policy being).
 */
export interface MindRow {
  id: number;
  model: boolean;
  thinkEvery: number;
  thinking: boolean;
  thought: string | null;
}

export interface StructureUpdate {
  id: number;
  x: number;
  y: number;
  kind: string;
  /** The being that raised it — so a structure can be shown as someone's. */
  builtBy: number;
}

/**
 * A being's own name, sent once when it is first seen and again if it changes.
 * `name` is the engine's raw field: empty means the being has not named itself,
 * and the lab gives it a designation rather than showing an id.
 */
export interface NameUpdate {
  id: number;
  name: string;
}

/**
 * What a being carries: the engine's own `GahallianBody.inventory`, item kind →
 * count, kinds at zero left out (an empty object carries nothing). Sent once
 * when the being is first seen and again whenever it changes.
 */
export interface InventoryUpdate {
  id: number;
  items: Record<string, number>;
}

/** A being died here. The view leaves a mark that fades. */
export interface DeathMark {
  id: number;
  x: number;
  y: number;
}

/** A being that heard an utterance, and how far from where it was said it stood, run units. */
export interface SpeechHearer {
  id: number;
  distance: number;
  /** Present when the hearer is the person's body in the run, not a being. */
  person?: true;
}

/** Hearers listed per utterance, nearest first; `hearersTotal` says how many there were. */
export const SPEECH_HEARERS_CAP = 12;

/**
 * Someone said something. `to` is where the addressed listener stood, if any.
 * Hearers are resolved by the run's own perception at the moment it was said
 * (`Experiment.hearersOf`): the living beings in earshot, less the speaker.
 */
export interface SpeechEvent {
  /** The speaker's id: a being's, the person's body's, or the engine's `OUTSIDE_SPEAKER_ID` for the person outside the run. */
  id: number;
  /** Present when the speaker is the person's body in the run (`speaker` is then that body's entity id). */
  byPersonBody?: true;
  x: number;
  y: number;
  to: { x: number; y: number } | null;
  tick: number;
  /** A body's id, or 'person' for the person speaking from outside the run (no body). */
  speaker: number | 'person';
  speechAct: string;
  /** The words, or null when the utterance carried none. */
  text: string | null;
  /**
   * Present when a language model wrote these words for this being: they match
   * an utterance in its model's last accepted reply, parsed exactly as the
   * engine parses it. Absent: the built-in policy's line (a model-driven being
   * also speaks those, between model thinks and when a call fails), or the person.
   */
  byModel?: true;
  hearers: SpeechHearer[];
  hearersTotal: number;
}

/**
 * The person's body in the run, read off the run every frame it exists. Needs
 * and health are the engine's own values (pressure 0 satisfied … 100
 * desperate). `doing` is the body's current plan step (a `GOAL_WORDS` word),
 * 'sleeping', or null with nothing to do.
 */
export interface PersonFrame {
  id: number;
  x: number;
  y: number;
  alive: boolean;
  hunger: number;
  rest: number;
  safety: number;
  social: number;
  health: number;
  sick: boolean;
  doing: string | null;
  /** The beings whose perception includes the body now (`Experiment.seenBy`), nearest first, run units; at most `SPEECH_HEARERS_CAP`. */
  seenBy: SpeechHearer[];
  seenByTotal: number;
}

/** What happened to or by the person's body, as the run reported it (its own event). */
export interface PersonEvent {
  tick: number;
  type: string;
  /** True when the body did it; false when it was done to the body (it was given something, attacked, …). */
  byYou: boolean;
  /** The event in words, e.g. "could not gather: too far". */
  text: string;
  /** Who else it involved (the giver or receiver of an item, …), if anyone. */
  otherId: number | null;
}

/**
 * One cell of the run's shared ground (`Experiment.groundEdits`): integer cell
 * indices (cell = floor(run coordinate / cellSize)), blocks dug below the
 * natural ground, and the run items placed on it, bottom first. A cell back to
 * natural travels as dug 0 with nothing placed.
 */
export interface GroundCellWire {
  x: number;
  y: number;
  dug: number;
  placed: string[];
}

/** A resource node's stock changed (an entity id from `WorldMessage.resources.ids`). */
export interface NodeStockUpdate {
  id: number;
  stock: number;
}

/**
 * One act for the person's body: the engine's `PersonIntent`, restated here so
 * the protocol stays type-only. `text` carries the words for Speak.
 */
export interface PersonIntentWire {
  kind: string;
  x?: number;
  y?: number;
  targetId?: number;
  objectKind?: string;
  durationTicks?: number;
  text?: string;
}

/**
 * The engine's discovery report on the unknown materials (`Experiment.discoveryReport`),
 * as the worker sends it. Without `reveal` the worker strips everything taken
 * from the hidden table: each material's `effect` and each rule's `truth` (its
 * grade against the table) are then absent.
 */
export interface DiscoveryWire {
  materials: { name: string; source: string; nodes: number; effect?: { hungerRelief: number; sickTicks: number } }[];
  rows: {
    id: number;
    person: boolean;
    material: string;
    gathered: number;
    eaten: number;
    sickened: number;
    hungerChange: number;
    rules: { ruleKey: string; statement: string; status: string; origin: string; testimonyFrom?: number; evidenceCount: number; confidence: number; truth?: string }[];
    toldInWords: { text: string; from: number; tick: number }[];
  }[];
}

/** Who a being is related to and who it is bonded to — asked for, never streamed. */
export interface TiesReport {
  id: number;
  /** Parents, children and siblings, by id. */
  kin: number[];
  /** The beings it trusts or is closest to, strongest first. */
  bonded: number[];
}

// ── Frame buffers ────────────────────────────────────────────────────────────

/**
 * One frame of world state. Fourteen buffers, transferred to the UI and
 * transferred straight back on `ack`, so the steady state is zero allocation on
 * both sides. `ids[i]`, `pos[2i]`/`pos[2i+1]`, `heading[i]`, `act[i]`,
 * `cond[i]`, `stage[i]`, `hunger[i]`, `rest[i]`, `goal[i]`, `planAt[i]` and
 * `planOf[i]` describe being i.
 *
 * The needs and the goal ride here rather than being asked for per being
 * because the roster shows them for everyone at once: three hundred `detail`
 * queries at 4 Hz would be twelve hundred round trips a second to say what
 * four hundred bytes of typed array already says.
 */
export interface FrameArrays {
  ids: Int32Array;
  pos: Float32Array;
  heading: Float32Array;
  act: Uint8Array;
  cond: Uint8Array;
  stage: Uint8Array;
  /** Need pressure in [0, 100]: 0 satisfied, 100 desperate. The engine's own sense. */
  hunger: Uint8Array;
  rest: Uint8Array;
  /** The current plan step's intent, by `GOAL_WORDS` code, or `GOAL_NONE`. */
  goal: Uint8Array;
  /** Which step of the plan it is on, 1-based; 0 while there is no plan. */
  planAt: Uint8Array;
  /** How many steps the plan has, clamped to 255. */
  planOf: Uint8Array;
  wildIds: Int32Array;
  wildPos: Float32Array;
  wildKind: Uint8Array;
}

export function allocFrameArrays(beings: number, wildlife: number): FrameArrays {
  const b = Math.max(1, beings);
  const w = Math.max(1, wildlife);
  return {
    ids: new Int32Array(b),
    pos: new Float32Array(b * 2),
    heading: new Float32Array(b),
    act: new Uint8Array(b),
    cond: new Uint8Array(b),
    stage: new Uint8Array(b),
    hunger: new Uint8Array(b),
    rest: new Uint8Array(b),
    goal: new Uint8Array(b).fill(GOAL_NONE),
    planAt: new Uint8Array(b),
    planOf: new Uint8Array(b),
    wildIds: new Int32Array(w),
    wildPos: new Float32Array(w * 2),
    wildKind: new Uint8Array(w),
  };
}

/** The buffers to hand to `postMessage`'s transfer list. */
export function frameBuffers(a: FrameArrays): ArrayBuffer[] {
  return [
    a.ids.buffer, a.pos.buffer, a.heading.buffer, a.act.buffer, a.cond.buffer, a.stage.buffer,
    a.hunger.buffer, a.rest.buffer, a.goal.buffer, a.planAt.buffer, a.planOf.buffer,
    a.wildIds.buffer, a.wildPos.buffer, a.wildKind.buffer,
  ] as ArrayBuffer[];
}

export function beingCapacity(a: FrameArrays): number {
  return a.ids.length;
}

export function wildlifeCapacity(a: FrameArrays): number {
  return a.wildIds.length;
}

/** True once the buffers have been transferred away (every view is detached). */
export function isDetached(a: FrameArrays): boolean {
  return a.ids.length === 0 || a.wildIds.length === 0;
}

// ── Kind tables ──────────────────────────────────────────────────────────────

/**
 * Turns kind names ("berryBush", "wolf") into Uint8 codes, and reports the
 * names it has newly assigned so the other side can extend its own table. The
 * UI never learns a kind twice and the wire never carries a repeated string.
 */
export class KindCodec {
  private readonly codes = new Map<string, number>();
  private pending: string[] = [];

  codeOf(name: string): number {
    const known = this.codes.get(name);
    if (known !== undefined) return known;
    if (this.codes.size >= MAX_KINDS) return KIND_UNKNOWN;
    const code = this.codes.size;
    this.codes.set(name, code);
    this.pending.push(name);
    return code;
  }

  /** Names assigned since the last drain, in code order. */
  drain(): string[] {
    if (this.pending.length === 0) return [];
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Every name assigned so far, in code order. */
  names(): string[] {
    return [...this.codes.keys()];
  }

  get size(): number {
    return this.codes.size;
  }
}

// ── UI → worker ──────────────────────────────────────────────────────────────

export type QueryRequest =
  | { name: 'detail'; id: number }
  | { name: 'ties'; id: number }
  /** Goals, plan, decisions, interactions and a page of memories for one body; `memoryOffset` counts back from the newest. */
  | { name: 'inspect'; id: number; memoryOffset: number }
  | { name: 'analysis' }
  | { name: 'society' }
  | { name: 'culture' }
  /** The unknown-materials report; `reveal` asks for the hidden table too (researcher only). */
  | { name: 'discovery'; reveal: boolean }
  /** A save of the run as it stands (the world is paused first and model thinks in flight are let land); `host` names the lab version. */
  | { name: 'save'; host: string }
  /** The run's experimental data as plain files; the hidden table goes in its own file only when `reveal`. */
  | { name: 'export'; reveal: boolean; host: string };

/** One file of an export: its name in the chosen folder, and its text. */
export interface ExportFile {
  name: string;
  content: string;
}

/** How a restore ended. */
export type RestoreOutcome =
  | { status: 'verified'; tick: number; modelDriven: number[]; liveModel: boolean }
  | { status: 'refused'; expected: SaveCheck | null; got: SaveCheck | null; problems: string[] }
  | { status: 'cancelled'; done: number; total: number };

export interface QueryResults {
  detail: AgentDetail | null;
  ties: TiesReport;
  /** Null when the id is no body in the run. */
  inspect: InspectionWire | null;
  analysis: AnalysisSnapshot;
  society: SocietyReport;
  culture: { culture: CultureReport; myth: MythReport };
  /** Null when the run has no unknown materials. */
  discovery: DiscoveryWire | null;
  save: { ok: true; content: string; tick: number } | { ok: false; reason: string };
  export: { files: ExportFile[] };
}

export type SimCommand =
  /**
   * Build a new world. `llm` non-null routes conscious minds back over the
   * bridge. The run always has a shared ground; `groundBlockM` is its cell size
   * and block height in metres (the block view's), or null for the engine's default.
   */
  | {
      kind: 'create';
      seed: string;
      population: number;
      llm: { model: string } | null;
      groundBlockM: number | null;
      /** The seed of the run's unknown materials (engine `unknownMaterials`); absent or null for none. */
      unknownSeed?: string | null;
    }
  | { kind: 'run'; running: boolean }
  | { kind: 'speed'; mult: number }
  /** Frames are only worth sending while something is drawing them. */
  | { kind: 'frames'; on: boolean }
  | { kind: 'select'; id: number | null }
  | { kind: 'idea'; text: string; targetId: number }
  /** The person outside the run says `text` at (x, y) in run coordinates; heard by proximity. */
  | { kind: 'say'; text: string; x: number; y: number; targetId?: number }
  /** The person enters the run as a body at (x, y), run coordinates. */
  | { kind: 'enter'; x: number; y: number }
  /** The person's body leaves the run. */
  | { kind: 'leave' }
  /** One act for the person's body, replacing what it was doing. */
  | { kind: 'person'; intent: PersonIntentWire }
  /** A language model plans for this being from now on (`Experiment.makeConscious`; there is no way back within a run). */
  | { kind: 'mind'; id: number }
  | { kind: 'query'; reqId: number; request: QueryRequest }
  /** Frame rendered — the buffers come home for reuse. */
  | { kind: 'ack'; arrays: FrameArrays }
  | { kind: 'llm-result'; reqId: number; text?: string; error?: string }
  /**
   * Restore a save (the parsed file, checked again here): a fresh run replayed to
   * the save's tick and compared with its fingerprint. `llm` is where model thinks
   * go after a verified restore (never during the replay).
   */
  | { kind: 'restore'; save: unknown; llm: { model: string } | null }
  | { kind: 'restore-cancel' }
  | { kind: 'dispose' };

// ── worker → UI ──────────────────────────────────────────────────────────────

export interface ResourcePayload {
  kinds: string[];
  count: number;
  pos: Float32Array;
  kind: Uint8Array;
  /** Each node's entity id in the run (what Gather names), and its stock when the world was built. */
  ids: Int32Array;
  stock: Uint16Array;
}

export function resourceBuffers(r: ResourcePayload): ArrayBuffer[] {
  return [r.pos.buffer, r.kind.buffer, r.ids.buffer, r.stock.buffer] as ArrayBuffer[];
}

export interface WorldMessage {
  kind: 'world';
  seed: string;
  population: number;
  backend: string;
  resources: ResourcePayload;
  /** The run's ground grid (metres): cell edge and block height. Its edits travel in frames. */
  ground: { cellSize: number; blockHeight: number } | null;
  /** The run's unknown materials by name (and their nodes' kind names), or null without them. Names only — never the table. */
  unknown: { seed: string; materials: { name: string; source: string }[] } | null;
}

export interface FrameMessage {
  kind: 'frame';
  tick: number;
  day: number;
  /** Beings written into the arrays. */
  beings: number;
  /** Beings alive in the sim. Greater than `beings` means something was dropped. */
  beingsAlive: number;
  /** Animals written into the arrays. */
  wildlife: number;
  /** Animals alive in the sim. Greater than `wildlife` means something was dropped. */
  wildlifeTotal: number;
  /** Animal-kind names newly assigned since the last frame; append to the table. */
  animalKinds: string[];
  /** Structures raised since the last frame. */
  structures: StructureUpdate[];
  /** Names first seen or changed since the last frame. */
  names: NameUpdate[];
  /** Inventories first seen or changed since the last frame. */
  inventories: InventoryUpdate[];
  /** Beings that died since the last frame. */
  deaths: DeathMark[];
  /** Utterances since the last frame. */
  speech: SpeechEvent[];
  /** The person's body, while there is one in the run. Its inventory travels in `inventories`. */
  person: PersonFrame | null;
  /** Events by or aimed at the person's body since the last frame. */
  personEvents: PersonEvent[];
  /** Resource-node stocks that changed since the last report (nodes that sprouted later are not included). */
  nodeStock: NodeStockUpdate[];
  /**
   * Ground cells: every edited cell when `groundAll` (the first frame of a
   * world and the first after frames turn on), else the cells changed since
   * the last frame.
   */
  ground: GroundCellWire[];
  groundAll: boolean;
  /**
   * 1 in full daylight, 0 in the dark of night. Full day covers exactly the
   * engine's own day (`isNight` is false); the dusk and dawn crossfades live
   * inside the engine's night, so the view never shows light the sim denies.
   */
  daylight: number;
  arrays: FrameArrays;
}

export interface StatsMessage {
  kind: 'stats';
  tick: number;
  day: number;
  alive: number;
  total: number;
  knowledge: number;
  exchanges: number;
  conflicts: number;
  sickness: number;
  shares: number;
  seedPlants: number;
  sprouts: number;
  builds: number;
  backend: string;
  deaths: number;
  pending: number;
  /** The speed preset the user asked for. */
  requestedMult: number;
  /**
   * The speed the sim is actually managing, measured over the last window. A
   * saturated CPU cannot run 2400× with 800 beings, and the label must not
   * claim otherwise.
   */
  achievedMult: number;
  /** Ticks the sim fell behind on and abandoned (never queued). Cumulative. */
  ticksDropped: number;
  /** Events since the last stats message, oldest first. */
  newFeed: FeedItem[];
  /** Every living being's mind, by id. */
  minds: MindRow[];
}

export type SimMessage =
  | { kind: 'ready'; version: number }
  | WorldMessage
  | FrameMessage
  | StatsMessage
  | { kind: 'detail'; id: number; detail: AgentDetail | null }
  /** The run's answer to enter / leave / an act: whether it was accepted, and why not. */
  | { kind: 'person-answer'; command: string; accepted: boolean; reason?: string }
  /** The run's answer to switching a being to a language model. */
  | { kind: 'mind-answer'; id: number; accepted: boolean; reason?: string }
  | { [K in keyof QueryResults]: { kind: 'query-result'; reqId: number; name: K; result: QueryResults[K] } }[keyof QueryResults]
  /** A query that can never be answered — the asker must not wait forever. */
  | { kind: 'query-failed'; reqId: number; message: string }
  /**
   * A conscious being needs a model. `prompt` is the exact message set the
   * engine composed (retry feedback already folded in); `input` is the
   * situation behind it, for a bridge that reasons rather than transports;
   * `worldId` names the adapter the engine composed the prompt FROM, because a
   * prompt's verb list is now that world's (engine W1-B3) and main cannot
   * rebuild it to check without knowing which world it was.
   */
  | { kind: 'llm-request'; reqId: number; prompt: unknown; input: unknown; worldId: string; /** The run's seed, for main's call log. */ seed: string }
  /** A restore's replay: ticks done of ticks to do. */
  | { kind: 'restore-progress'; done: number; total: number }
  | { kind: 'restore-result'; result: RestoreOutcome }
  | { kind: 'error'; message: string };
