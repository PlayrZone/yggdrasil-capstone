import type { IMindBackend } from '../consciousness/IMindBackend.js';
import type { ThinkPrompt } from '../consciousness/prompt.js';
import type { ThinkInput } from '../contract/types.js';
import type { PersonLedgerEntry } from '../record/types.js';
import { ENGINE_VERSION } from '../version.js';
import { Experiment } from './Experiment.js';
import { digestText, fingerprintOf } from './fingerprint.js';
import type { ExperimentOptions } from './options.js';
import type { PersonIntent } from './Interventions.js';

/**
 * SAVE AND RESTORE BY REPLAY (docs/unified-lab/SAVE-EXPORT-2026-12-19.md).
 *
 * A run is a pure function of its options and of what came in from outside, so
 * a save holds only those and the run's fingerprint at the save tick. A restore
 * builds a fresh run, advances it to the saved tick while feeding the recorded
 * inputs at their ticks (and the recorded model replies at the ticks they
 * landed), and compares the fingerprint. Equal: verified. Not equal: refused.
 * No world state is ever serialised.
 */

export const RUN_SAVE_FORMAT = 'yggdrasil-run-save';
export const RUN_SAVE_VERSION = 1;

/** The options a run was created with, less what cannot be written down (backend, clock, recording). */
export type SavedOptions = Omit<ExperimentOptions, 'mindBackend' | 'now' | 'recording'>;

/**
 * One thing that came in from outside and changed the run, with the tick it took
 * effect at (the run's tick when the host called it, between two advances).
 * Calls that changed nothing (a refused enter, an idea with no words) are not kept.
 * A person's enter, leave and commands are kept exactly as the person ledger wrote them.
 */
export type OutsideInput =
  | { tick: number; kind: 'person'; entry: PersonLedgerEntry }
  | { tick: number; kind: 'model-mind'; id: number }
  | { tick: number; kind: 'say'; text: string; x: number; y: number; targetId?: number }
  | { tick: number; kind: 'idea'; text: string; target: number | 'all'; reached: number };

/**
 * One call a model-driven being's think made to its backend, and how it ended:
 * at which run tick (`settledTick`) and after how many outside inputs
 * (`afterInputs`) the answer came back, and the raw reply or the failure text.
 */
export interface RecordedCall {
  being: number;
  askedTick: number;
  /** 0 for a think's first call, 1 for its retry. */
  attempt: number;
  settledTick: number;
  afterInputs: number;
  reply?: string;
  failure?: string;
  /** The failure was a program error (the engine rethrows it rather than falling back). */
  fatal?: true;
}

/** What a restore must match: the run fingerprint, plus what that fingerprint does not walk. */
export interface SaveCheck {
  fingerprint: string;
  /** Digest of the run's ground edits (`Experiment.groundEdits`). */
  ground: string;
  /** Model-driven beings, ascending. */
  conscious: number[];
  /** People's bodies in the run, ascending. */
  people: number[];
}

export interface RunSave {
  format: typeof RUN_SAVE_FORMAT;
  version: typeof RUN_SAVE_VERSION;
  engineVersion: string;
  /** Who wrote it (e.g. "yggdrasil-lab 0.3.6"). */
  host: string;
  options: SavedOptions;
  /** The run's model backend, or null when it was built without one. */
  model: { modelId: string } | null;
  tick: number;
  inputs: OutsideInput[];
  thinks: RecordedCall[];
  check: SaveCheck;
}

export function saveCheckOf(exp: Experiment): SaveCheck {
  return {
    fingerprint: fingerprintOf(exp),
    ground: digestText(JSON.stringify(exp.groundEdits())),
    conscious: [...exp.conscious].sort((a, b) => a - b),
    people: [...exp.people].sort((a, b) => a - b),
  };
}

/** Field-by-field differences between two checks, in words; empty when they agree. */
export function checkDifferences(expected: SaveCheck, got: SaveCheck): string[] {
  const out: string[] = [];
  if (expected.fingerprint !== got.fingerprint) out.push(`fingerprint: saved ${expected.fingerprint}, restored ${got.fingerprint}`);
  if (expected.ground !== got.ground) out.push(`ground edits: saved ${expected.ground}, restored ${got.ground}`);
  if (expected.conscious.join(',') !== got.conscious.join(',')) out.push(`model-driven beings: saved [${expected.conscious}], restored [${got.conscious}]`);
  if (expected.people.join(',') !== got.people.join(',')) out.push(`people's bodies: saved [${expected.people}], restored [${got.people}]`);
  return out;
}

function isProgramError(err: unknown): boolean {
  if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError || err instanceof SyntaxError) return true;
  return typeof err === 'object' && err !== null && (err as { fatal?: unknown }).fatal === true;
}

/** A recorded failure thrown again: `String(err)` gives back exactly the text the live run's engine saw. */
class ReplayedFailure extends Error {
  constructor(private readonly text: string, fatal: boolean) {
    super(text);
    if (fatal) (this as unknown as { fatal: boolean }).fatal = true;
  }

  override toString(): string {
    return this.text;
  }
}

interface Held {
  call: RecordedCall;
  seq: number;
  resolve: (raw: string) => void;
  reject: (err: Error) => void;
}

/**
 * The run's model backend, wrapped so that every call is written down
 * (`calls`) — and, in a restore, so that the recorded calls are answered again
 * at the ticks they landed without the live backend ever being asked.
 *
 * Replay: a call is matched to the record by (being, tick asked, attempt) and
 * held until the replay driver releases it (`releaseNext`), which it does at the
 * recorded tick and after the recorded number of outside inputs, one at a time
 * in recorded order. A call the record does not have is a divergence: it is
 * refused as a program error and the live backend is not called. After the
 * restore is verified the host calls `goLive()`, and new calls go to `live`.
 */
export class JournaledBackend implements IMindBackend {
  readonly calls: RecordedCall[] = [];
  /** Calls handed to the live backend (zero while replaying, always). */
  liveCalls = 0;
  /** What went wrong in a replay, in words. */
  readonly divergences: string[] = [];
  private clock: { readonly tick: number; readonly inputCount: number } = { tick: 0, inputCount: 0 };
  private readonly started = new Map<string, number>();
  private readonly recorded = new Map<string, { call: RecordedCall; seq: number }>();
  private readonly held: Held[] = [];
  private replaying: boolean;

  constructor(
    readonly modelId: string,
    private readonly live: IMindBackend | null,
    replay: readonly RecordedCall[] = [],
    /** Told of every reply the run receives, live or replayed (the lab marks model-written words with it). */
    private readonly onReply?: (being: number, raw: string) => void,
  ) {
    replay.forEach((call, seq) => this.recorded.set(`${call.being}:${call.askedTick}:${call.attempt}`, { call, seq }));
    this.replaying = replay.length > 0;
  }

  /** The run whose tick and input count stamp each call. */
  attachClock(clock: { readonly tick: number; readonly inputCount: number }): void {
    this.clock = clock;
  }

  complete(prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    const being = input.snapshot.id;
    const askedTick = input.worldView.tick;
    const key = `${being}:${askedTick}`;
    const attempt = this.started.get(key) ?? 0;
    this.started.set(key, attempt + 1);
    if (this.replaying) {
      const found = this.recorded.get(`${key}:${attempt}`);
      if (!found) {
        this.divergences.push(`being ${being} asked its model at tick ${askedTick} (call ${attempt + 1}), which the save does not record`);
        return Promise.reject(new ReplayedFailure('REPLAY_DIVERGED', true));
      }
      this.recorded.delete(`${key}:${attempt}`);
      return new Promise<string>((resolve, reject) => this.held.push({ call: found.call, seq: found.seq, resolve, reject }));
    }
    return this.callLive(prompt, input, being, askedTick, attempt);
  }

  private async callLive(prompt: ThinkPrompt, input: ThinkInput, being: number, askedTick: number, attempt: number): Promise<string> {
    const base = { being, askedTick, attempt };
    try {
      if (!this.live) throw new Error('NO_MODEL: this run has no model backend now');
      this.liveCalls++;
      const raw = await this.live.complete(prompt, input);
      this.calls.push({ ...base, settledTick: this.clock.tick, afterInputs: this.clock.inputCount, reply: raw });
      this.onReply?.(being, raw);
      return raw;
    } catch (err) {
      const call: RecordedCall = { ...base, settledTick: this.clock.tick, afterInputs: this.clock.inputCount, failure: String(err) };
      if (isProgramError(err)) call.fatal = true;
      this.calls.push(call);
      throw err;
    }
  }

  /** Recorded calls not yet released (asked or not). */
  get outstanding(): number {
    return this.recorded.size + this.held.length;
  }

  /** The ticks at which recorded calls still have to land, ascending. */
  landingTicks(): number[] {
    const ticks = new Set<number>();
    for (const { call } of this.recorded.values()) ticks.add(call.settledTick);
    for (const h of this.held) ticks.add(h.call.settledTick);
    return [...ticks].sort((a, b) => a - b);
  }

  /**
   * Answer the first held call (in recorded order) that landed by `tick` after at
   * most `inputsApplied` inputs. Returns false when none is due.
   */
  releaseNext(tick: number, inputsApplied: number): boolean {
    let best = -1;
    for (let i = 0; i < this.held.length; i++) {
      const h = this.held[i]!;
      if (h.call.settledTick <= tick && h.call.afterInputs <= inputsApplied && (best < 0 || h.seq < this.held[best]!.seq)) best = i;
    }
    if (best < 0) return false;
    const [h] = this.held.splice(best, 1) as [Held];
    if (h.call.settledTick !== tick || h.call.afterInputs !== inputsApplied) {
      this.divergences.push(`the reply to being ${h.call.being} (asked at tick ${h.call.askedTick}) landed at tick ${h.call.settledTick} but was only asked for by tick ${tick}`);
    }
    this.calls.push({ ...h.call });
    if (h.call.reply !== undefined) {
      this.onReply?.(h.call.being, h.call.reply);
      h.resolve(h.call.reply);
    } else {
      h.reject(new ReplayedFailure(h.call.failure ?? '', h.call.fatal === true));
    }
    return true;
  }

  /** The restore was verified: new calls go to the live backend from now on. */
  goLive(): void {
    this.replaying = false;
  }
}

/**
 * The save of a run as it stands. Refused (an Error) when the run cannot be
 * restored exactly: a model think is still in flight (settle first), the run
 * used an intervention the input log does not keep, or it has model-driven
 * beings but no record of their calls.
 */
export function buildRunSave(exp: Experiment, backend: JournaledBackend | null, host: string): RunSave {
  if (exp.cognitionPending() > 0) throw new Error('a model think is still in flight; wait for it to land, then save');
  if (exp.replayBlocker) throw new Error(`this run cannot be restored exactly: ${exp.replayBlocker}`);
  if (exp.conscious.size > 0 && !backend) throw new Error('this run has model-driven beings but no record of their model calls');
  const hasModel = exp.backendLabel !== 'reflex';
  const save: RunSave = {
    format: RUN_SAVE_FORMAT,
    version: RUN_SAVE_VERSION,
    engineVersion: ENGINE_VERSION,
    host,
    options: exp.createdOptions(),
    model: hasModel ? { modelId: backend?.modelId ?? exp.backendLabel } : null,
    tick: exp.tick,
    inputs: exp.inputLog(),
    thinks: backend ? backend.calls.map((c) => ({ ...c })) : [],
    check: saveCheckOf(exp),
  };
  // What is written must read back as itself (a value JSON cannot hold would come back different).
  const reread = parseRunSave(JSON.parse(JSON.stringify(save)));
  if (!reread.ok) throw new Error(`this run cannot be saved exactly: ${reread.reason}`);
  return save;
}

// ─── Reading a save (every field checked, unknown fields refused) ────────────

/** Bounds on what a save may hold. */
export const SAVE_LIMITS = { string: 256 * 1024, inputs: 1_000_000, thinks: 10_000, agents: 100_000 } as const;

type Obj = Record<string, unknown>;

class SaveError extends Error {}

function bad(where: string, what: string): never {
  throw new SaveError(`${where}: ${what}`);
}

function obj(v: unknown, where: string, required: readonly string[], optional: readonly string[] = []): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(where, 'not an object');
  const o = v as Obj;
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) bad(where, `unknown field "${k}"`);
  for (const k of required) if (!(k in o)) bad(where, `missing field "${k}"`);
  return o;
}

function str(v: unknown, where: string): string {
  if (typeof v !== 'string' || v.length > SAVE_LIMITS.string) bad(where, 'not a string of allowed length');
  return v;
}

function int(v: unknown, where: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) bad(where, `not an integer ≥ ${min}`);
  return v;
}

function num(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(where, 'not a finite number');
  return v;
}

function bool(v: unknown, where: string): boolean {
  if (typeof v !== 'boolean') bad(where, 'not true or false');
  return v;
}

function oneOf<T extends string>(v: unknown, where: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) bad(where, `not one of ${allowed.join(', ')}`);
  return v as T;
}

function arr(v: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) bad(where, `not a list of at most ${max}`);
  return v;
}

const BOOLEAN_OPTIONS = ['mythBehavior', 'leadership', 'offerMaking', 'craftLearning', 'sharedGround', 'groundMovement', 'conversation'] as const;

function readOptions(v: unknown): SavedOptions {
  const o = obj(v, 'options', ['seed'], ['agentCount', 'scenario', 'activityRadius', 'groundCellSize', 'groundBlockHeight', 'unknownMaterials', 'provenance', ...BOOLEAN_OPTIONS]);
  str(o['seed'], 'options.seed');
  if (o['agentCount'] !== undefined) int(o['agentCount'], 'options.agentCount', 1);
  if (o['scenario'] !== undefined) oneOf(o['scenario'], 'options.scenario', ['forager-classic', 'forager-continent']);
  for (const k of ['activityRadius', 'groundCellSize', 'groundBlockHeight']) if (o[k] !== undefined) num(o[k], `options.${k}`);
  if (o['provenance'] !== undefined) oneOf(o['provenance'], 'options.provenance', ['off', 'compact', 'full']);
  for (const k of BOOLEAN_OPTIONS) if (o[k] !== undefined) bool(o[k], `options.${k}`);
  if (o['unknownMaterials'] !== undefined) str(obj(o['unknownMaterials'], 'options.unknownMaterials', ['seed'])['seed'], 'options.unknownMaterials.seed');
  return o as SavedOptions;
}

const INTENT_NUMBERS = ['x', 'y', 'targetId', 'durationTicks'];
const INTENT_STRINGS = ['objectKind', 'buildKind', 'text'];

function readPersonEntry(v: unknown, where: string): void {
  const kind = oneOf((v as Obj | null)?.['action'], `${where}.action`, ['enter', 'leave', 'command']);
  if (kind === 'enter') {
    const e = obj(v, where, ['tick', 'action', 'personId', 'x', 'y', 'name']);
    num(e['x'], `${where}.x`);
    num(e['y'], `${where}.y`);
    str(e['name'], `${where}.name`);
  } else if (kind === 'leave') {
    obj(v, where, ['tick', 'action', 'personId']);
  } else {
    const e = obj(v, where, ['tick', 'action', 'personId', 'intent', 'accepted']);
    bool(e['accepted'], `${where}.accepted`);
    const intent = obj(e['intent'], `${where}.intent`, ['kind'], [...INTENT_NUMBERS, ...INTENT_STRINGS]);
    str(intent['kind'], `${where}.intent.kind`);
    for (const k of INTENT_NUMBERS) if (intent[k] !== undefined) num(intent[k], `${where}.intent.${k}`);
    for (const k of INTENT_STRINGS) if (intent[k] !== undefined) str(intent[k], `${where}.intent.${k}`);
  }
  int((v as Obj)['tick'], `${where}.tick`);
  int((v as Obj)['personId'], `${where}.personId`);
}

function readInput(v: unknown, where: string): OutsideInput {
  const kind = oneOf((v as Obj | null)?.['kind'], `${where}.kind`, ['person', 'model-mind', 'say', 'idea']);
  if (kind === 'person') {
    const o = obj(v, where, ['tick', 'kind', 'entry']);
    readPersonEntry(o['entry'], `${where}.entry`);
    if ((o['entry'] as Obj)['tick'] !== o['tick']) bad(where, 'entry tick differs from input tick');
  } else if (kind === 'model-mind') {
    int(obj(v, where, ['tick', 'kind', 'id'])['id'], `${where}.id`);
  } else if (kind === 'say') {
    const o = obj(v, where, ['tick', 'kind', 'text', 'x', 'y'], ['targetId']);
    str(o['text'], `${where}.text`);
    num(o['x'], `${where}.x`);
    num(o['y'], `${where}.y`);
    if (o['targetId'] !== undefined) num(o['targetId'], `${where}.targetId`);
  } else {
    const o = obj(v, where, ['tick', 'kind', 'text', 'target', 'reached']);
    str(o['text'], `${where}.text`);
    if (o['target'] !== 'all') num(o['target'], `${where}.target`);
    int(o['reached'], `${where}.reached`);
  }
  int((v as Obj)['tick'], `${where}.tick`);
  return v as OutsideInput;
}

function readCall(v: unknown, where: string, inputs: number, tick: number): RecordedCall {
  const o = obj(v, where, ['being', 'askedTick', 'attempt', 'settledTick', 'afterInputs'], ['reply', 'failure', 'fatal']);
  int(o['being'], `${where}.being`);
  int(o['attempt'], `${where}.attempt`);
  if (int(o['settledTick'], `${where}.settledTick`) > tick) bad(where, 'landed after the save tick');
  if (int(o['askedTick'], `${where}.askedTick`) > (o['settledTick'] as number)) bad(where, 'landed before it was asked');
  if (int(o['afterInputs'], `${where}.afterInputs`) > inputs) bad(where, 'counts more inputs than the save has');
  if ((o['reply'] === undefined) === (o['failure'] === undefined)) bad(where, 'needs exactly one of reply and failure');
  if (o['reply'] !== undefined) str(o['reply'], `${where}.reply`);
  if (o['failure'] !== undefined) str(o['failure'], `${where}.failure`);
  if (o['fatal'] !== undefined && o['fatal'] !== true) bad(where, 'fatal must be true when present');
  return o as unknown as RecordedCall;
}

function readIds(v: unknown, where: string): void {
  for (const [i, id] of arr(v, where, SAVE_LIMITS.agents).entries()) int(id, `${where}[${i}]`);
}

/** Check a parsed save file. Every field is checked; an unknown field or another format version is refused. */
export function parseRunSave(value: unknown): { ok: true; save: RunSave } | { ok: false; reason: string } {
  try {
    const o = obj(value, 'save', ['format', 'version', 'engineVersion', 'host', 'options', 'model', 'tick', 'inputs', 'thinks', 'check']);
    if (o['format'] !== RUN_SAVE_FORMAT) bad('save.format', `not "${RUN_SAVE_FORMAT}"`);
    if (o['version'] !== RUN_SAVE_VERSION) bad('save.version', `${JSON.stringify(o['version'])} — this engine reads version ${RUN_SAVE_VERSION} only`);
    str(o['engineVersion'], 'save.engineVersion');
    str(o['host'], 'save.host');
    readOptions(o['options']);
    if (o['model'] !== null) str(obj(o['model'], 'save.model', ['modelId'])['modelId'], 'save.model.modelId');
    const tick = int(o['tick'], 'save.tick');
    const inputs = arr(o['inputs'], 'save.inputs', SAVE_LIMITS.inputs).map((v, i) => readInput(v, `save.inputs[${i}]`));
    let last = 0;
    for (const [i, input] of inputs.entries()) {
      if (input.tick < last || input.tick > tick) bad(`save.inputs[${i}]`, 'tick out of order or after the save tick');
      last = input.tick;
    }
    const thinks = arr(o['thinks'], 'save.thinks', SAVE_LIMITS.thinks).map((v, i) => readCall(v, `save.thinks[${i}]`, inputs.length, tick));
    if (thinks.length > 0 && o['model'] === null) bad('save.thinks', 'model calls in a run without a model');
    const check = obj(o['check'], 'save.check', ['fingerprint', 'ground', 'conscious', 'people']);
    str(check['fingerprint'], 'save.check.fingerprint');
    str(check['ground'], 'save.check.ground');
    readIds(check['conscious'], 'save.check.conscious');
    readIds(check['people'], 'save.check.people');
    return { ok: true, save: value as RunSave };
  } catch (e) {
    if (e instanceof SaveError) return { ok: false, reason: e.message };
    throw e;
  }
}

// ─── Restoring a save ────────────────────────────────────────────────────────

export interface ReplayOptions {
  /** Where model thinks go after a verified restore (none during the replay). Null or absent: they fail and the being falls back. */
  live?: IMindBackend | null;
  /** Called with the fresh run before its first tick, so a host can listen to it (its bus, its decisions). */
  attach?: (exp: Experiment) => void;
  /** Passed to `JournaledBackend` for every reply, replayed or live. */
  onReply?: (being: number, raw: string) => void;
  onProgress?: (done: number, total: number) => void;
  /** Asked between slices; true stops the replay. */
  cancelled?: () => boolean;
  /** Wall time between two yields to the event loop, in ms (default 100). */
  yieldEveryMs?: number;
}

export type ReplayResult =
  | { status: 'verified'; exp: Experiment; backend: JournaledBackend | null; check: SaveCheck }
  | { status: 'refused'; expected: SaveCheck; got: SaveCheck | null; problems: string[] }
  | { status: 'cancelled'; done: number; total: number };

/** Ticks advanced between two checks of the clock and of the next event. */
const REPLAY_CHUNK = 240;

function macrotask(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function applyInput(exp: Experiment, input: OutsideInput): string | null {
  const at = `the input at tick ${input.tick}`;
  if (input.kind === 'model-mind') return exp.makeConscious(input.id) ? null : `${at} (model mind for ${input.id}) was refused`;
  if (input.kind === 'say') return exp.sayAt(input.text, input.x, input.y, input.targetId) ? null : `${at} (words) was not heard as before`;
  if (input.kind === 'idea') {
    const reached = exp.giveIdea(input.text, input.target);
    return reached === input.reached ? null : `${at} (idea) reached ${reached}, the save says ${input.reached}`;
  }
  const e = input.entry;
  if (e.action === 'enter') {
    const id = exp.embodyPerson({ x: e.x, y: e.y, name: e.name });
    return id === e.personId ? null : `${at} (enter) made body ${id}, the save says ${e.personId}`;
  }
  if (e.action === 'leave') return exp.removePerson(e.personId) ? null : `${at} (leave) was refused`;
  const answer = exp.commandPerson(e.personId, e.intent as unknown as PersonIntent);
  return answer.accepted === e.accepted ? null : `${at} (${String(e.intent['kind'])}) was ${answer.accepted ? 'accepted' : 'refused'}, the save says ${e.accepted ? 'accepted' : 'refused'}`;
}

/**
 * Restore a save: a fresh run from its options, advanced to its tick with the
 * recorded inputs and model replies fed in, then the fingerprint compared. The
 * live backend is never called during the replay; on a verified restore the
 * returned backend has gone live.
 */
export async function replayRun(save: RunSave, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const problems: string[] = [];
  const backend = save.model ? new JournaledBackend(save.model.modelId, opts.live ?? null, save.thinks, opts.onReply) : null;
  let exp: Experiment;
  try {
    exp = new Experiment({ ...save.options, ...(backend ? { mindBackend: backend } : {}) });
  } catch (e) {
    return { status: 'refused', expected: save.check, got: null, problems: [`the run could not be built from the saved options: ${e instanceof Error ? e.message : String(e)}`] };
  }
  backend?.attachClock(exp);
  opts.attach?.(exp);
  const inputs = save.inputs;
  const total = save.tick;
  const yieldEvery = opts.yieldEveryMs ?? 100;
  let next = 0;
  let lastYield = Date.now();
  for (;;) {
    // At this tick boundary: replies and inputs in the order they came in.
    for (;;) {
      if (backend && backend.releaseNext(exp.tick, next)) {
        await macrotask(); // the reply is applied as it was live: in its own turn of the event loop
        continue;
      }
      if (next < inputs.length && inputs[next]!.tick <= exp.tick) {
        const input = inputs[next++]!;
        if (input.tick !== exp.tick) problems.push(`the input at tick ${input.tick} could only be applied at tick ${exp.tick}`);
        const problem = applyInput(exp, input);
        if (problem) problems.push(problem);
        continue;
      }
      break;
    }
    if (exp.tick >= total) break;
    let step = Math.min(total - exp.tick, REPLAY_CHUNK);
    if (next < inputs.length) step = Math.min(step, inputs[next]!.tick - exp.tick);
    const landing = backend?.landingTicks().find((t) => t > exp.tick);
    if (landing !== undefined) step = Math.min(step, landing - exp.tick);
    exp.advance(Math.max(1, step));
    if (Date.now() - lastYield >= yieldEvery) {
      opts.onProgress?.(exp.tick, total);
      await macrotask();
      lastYield = Date.now();
      if (opts.cancelled?.()) return { status: 'cancelled', done: exp.tick, total };
    }
  }
  opts.onProgress?.(exp.tick, total);
  if (backend) {
    if (backend.outstanding > 0) problems.push(`${backend.outstanding} recorded model call(s) were never asked for`);
    problems.push(...backend.divergences);
    if (backend.liveCalls > 0) problems.push(`${backend.liveCalls} call(s) reached the live backend during the replay`);
  }
  if (exp.cognitionPending() > 0) problems.push('a model think was still in flight at the save tick');
  const got = saveCheckOf(exp);
  problems.push(...checkDifferences(save.check, got));
  if (problems.length > 0) return { status: 'refused', expected: save.check, got, problems };
  backend?.goLive();
  return { status: 'verified', exp, backend, check: got };
}
