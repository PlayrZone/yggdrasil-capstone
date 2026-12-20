import {
  frameBuffers,
  PROTOCOL_VERSION,
  type FrameMessage,
  type PersonIntentWire,
  type QueryRequest,
  type QueryResults,
  type RestoreOutcome,
  type SimCommand,
  type SimMessage,
  type StatsMessage,
  type WorldMessage,
  type AgentDetail,
} from './protocol.js';
import type { ModelCallStatus } from '../../preload/index.js';

type Listener<T> = (value: T) => void;

/** The run's answer to switching a being to a language model. */
export interface MindAnswer {
  id: number;
  accepted: boolean;
  reason?: string;
}

/**
 * The model calls, as the UI shows them: main's counter (null until it has
 * answered) and the last think call that failed, with whether main's call guard
 * refused it (the provider was then not called) or it failed for another reason.
 */
export interface ModelCallReport {
  status: ModelCallStatus | null;
  lastFailure: { beingId: number | null; message: string; refused: boolean } | null;
}

/** Main's call guard words every refusal starting with this (`callGuard.ts`). */
const GUARD_REFUSAL = /MODEL_CALL_(CAP_REACHED|COUNTER_UNREADABLE|COUNTER_LOCKED)[^]*/;

function beingOf(input: unknown): number | null {
  const snapshot = typeof input === 'object' && input !== null ? (input as { snapshot?: unknown }).snapshot : undefined;
  const id = typeof snapshot === 'object' && snapshot !== null ? (snapshot as { id?: unknown }).id : undefined;
  return typeof id === 'number' ? id : null;
}

/** A restore's progress, or how it ended. */
export type RestoreEvent = { progress: { done: number; total: number } } | { result: RestoreOutcome };

/** The run's answer to enter, leave or one act of the person's body. */
export interface PersonAnswer {
  command: string;
  accepted: boolean;
  reason?: string;
}
type Unsubscribe = () => void;

function emit<T>(set: Set<Listener<T>>, value: T): void {
  for (const listener of set) listener(value);
}

/** The slice of `Worker` this client uses — so a test can supply a fake one. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: SimMessage }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
}

/** Why the simulation is no longer running, and where it got to. */
export interface SimFault {
  reason: string;
  /** The last day the UI saw. A frozen world is honest about when it froze. */
  day: number;
}

export interface SimClientOptions {
  /** How a worker is made. Injected by tests; defaults to the real sim worker. */
  spawn?: () => WorkerLike;
  now?: () => number;
  /** Silence, while the sim is meant to be running, that counts as death. */
  wedgeMs?: number;
  /** The internal watchdog timer. Tests drive `checkHealth()` by hand instead. */
  watchdog?: boolean;
}

const DEFAULT_WEDGE_MS = 5000;
const WATCHDOG_INTERVAL_MS = 1000;

function spawnSimWorker(): WorkerLike {
  return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'yggdrasil-sim' }) as unknown as WorkerLike;
}

/**
 * The UI thread's handle on the sim worker.
 *
 * It imports the protocol and nothing else — no engine, no sim — so the
 * simulation cannot creep back onto this thread by an innocent import. Frame
 * buffers are handed to the listeners and then transferred straight back to the
 * worker for reuse, so a listener must read what it needs synchronously.
 *
 * It also watches the worker for death. A worker that throws, that is sent a
 * message it cannot read, that calls `close()` on itself, or that simply wedges
 * mid-tick all look the same from here: the frames stop. So the client tracks
 * when it last heard anything and, past `wedgeMs` of silence while the sim is
 * supposed to be running, declares a fault — every pending request rejects and
 * the UI is told, rather than animating a corpse.
 */
export class SimClient {
  private worker: WorkerLike;
  private readonly spawn: () => WorkerLike;
  private readonly now: () => number;
  private readonly wedgeMs: number;
  private watchdogTimer = 0;

  private reqSeq = 0;
  private readonly pending = new Map<number, { resolve: (value: never) => void; reject: (e: Error) => void }>();
  private readonly frameListeners = new Set<Listener<FrameMessage>>();
  private readonly statsListeners = new Set<Listener<StatsMessage>>();
  private readonly detailListeners = new Set<Listener<AgentDetail | null>>();
  private readonly worldListeners = new Set<Listener<WorldMessage>>();
  private readonly faultListeners = new Set<Listener<SimFault | null>>();
  private readonly personListeners = new Set<Listener<PersonAnswer>>();
  private readonly mindListeners = new Set<Listener<MindAnswer>>();
  private readonly callListeners = new Set<Listener<ModelCallReport>>();
  private readonly restoreListeners = new Set<Listener<RestoreEvent>>();
  private calls: ModelCallReport = { status: null, lastFailure: null };

  private fault: SimFault | null = null;
  private lastDay = 0;
  private lastHeard = 0;
  private expectRunning = false;
  private disposed = false;
  /** State a fresh worker has to be told again, because it was never told. */
  private speed = 1;
  private framesOn = true;
  /** True once a world has been built on the current worker. */
  private worldOnWorker = false;

  constructor(options: SimClientOptions = {}) {
    this.spawn = options.spawn ?? spawnSimWorker;
    this.now = options.now ?? (() => Date.now());
    this.wedgeMs = options.wedgeMs ?? DEFAULT_WEDGE_MS;
    this.worker = this.attach(this.spawn());
    if (options.watchdog !== false) {
      this.watchdogTimer = setInterval(() => this.checkHealth(), WATCHDOG_INTERVAL_MS) as unknown as number;
    }
  }

  private attach(worker: WorkerLike): WorkerLike {
    worker.onmessage = (event): void => this.receive(event.data);
    worker.onerror = (event): void => this.fail(`the simulation worker crashed${event.message ? `: ${event.message}` : ''}`);
    worker.onmessageerror = (): void => this.fail('the simulation sent a message the interface could not read');
    this.lastHeard = this.now();
    return worker;
  }

  onFrame(listener: Listener<FrameMessage>): Unsubscribe {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onStats(listener: Listener<StatsMessage>): Unsubscribe {
    this.statsListeners.add(listener);
    return () => this.statsListeners.delete(listener);
  }

  onDetail(listener: Listener<AgentDetail | null>): Unsubscribe {
    this.detailListeners.add(listener);
    return () => this.detailListeners.delete(listener);
  }

  onWorld(listener: Listener<WorldMessage>): Unsubscribe {
    this.worldListeners.add(listener);
    return () => this.worldListeners.delete(listener);
  }

  /** Fires with a fault when the sim dies, and with null when a restart clears it. */
  onFault(listener: Listener<SimFault | null>): Unsubscribe {
    this.faultListeners.add(listener);
    if (this.fault) listener(this.fault);
    return () => this.faultListeners.delete(listener);
  }

  get currentFault(): SimFault | null {
    return this.fault;
  }

  /**
   * Build a world, on a worker that has never held one.
   *
   * A second world on the same worker leaves the first one's cost behind: the
   * old Experiment is dropped, but a worker that has grown a heap to hold a
   * few hundred minds, their memories and a full event log does not give that
   * memory back — a fresh Day 1 sits behind a gigabyte and a half of a world
   * that no longer exists. So a new world gets a new worker, and the old one is
   * terminated, which is the only way this process actually reclaims it.
   */
  createWorld(
    seed: string,
    population: number,
    llm: { model: string } | null,
    groundBlockM: number | null = null,
    /** The seed of the run's unknown materials, or null for a run without them. */
    unknownSeed: string | null = null,
  ): void {
    if (this.disposed) return;
    if (this.worldOnWorker) this.respawn('NEW_WORLD');
    this.worldOnWorker = true;
    this.post({ kind: 'create', seed, population, llm, groundBlockM, unknownSeed });
  }

  setRunning(running: boolean): void {
    this.expectRunning = running;
    this.lastHeard = this.now(); // a resumed world gets the full grace period
    this.post({ kind: 'run', running });
  }

  setSpeed(mult: number): void {
    this.speed = mult;
    this.post({ kind: 'speed', mult });
  }

  /** Stop paying for frames nobody is drawing (the world tab is hidden). */
  setFrames(on: boolean): void {
    this.framesOn = on;
    this.post({ kind: 'frames', on });
  }

  select(id: number | null): void {
    this.post({ kind: 'select', id });
  }

  giveIdea(text: string, targetId: number): void {
    this.post({ kind: 'idea', text, targetId });
  }

  /** The person outside the run says `text` at (x, y), run coordinates. Unaddressed: everyone in earshot. */
  say(text: string, x: number, y: number): void {
    this.post({ kind: 'say', text, x, y });
  }

  /** The person enters the run as a body at (x, y), run coordinates; the answer comes through `onPersonAnswer`. */
  enter(x: number, y: number): void {
    this.post({ kind: 'enter', x, y });
  }

  leave(): void {
    this.post({ kind: 'leave' });
  }

  /**
   * Restore a save (the file main read and checked) on a fresh worker: the run is
   * replayed and compared with the save's fingerprint. Progress and the outcome
   * come through `onRestore`. `llm` is where model thinks go after a verified
   * restore, never during the replay.
   */
  restoreWorld(save: unknown, llm: { model: string } | null): void {
    if (this.disposed) return;
    if (this.worldOnWorker) this.respawn('NEW_WORLD');
    this.worldOnWorker = true;
    this.post({ kind: 'restore', save, llm });
  }

  cancelRestore(): void {
    this.post({ kind: 'restore-cancel' });
  }

  /** A restore's progress (ticks done of ticks to do) and how it ended. */
  onRestore(listener: Listener<RestoreEvent>): Unsubscribe {
    this.restoreListeners.add(listener);
    return () => this.restoreListeners.delete(listener);
  }

  /** One act for the person's body (MoveTo, Gather, Eat, Give, Speak, …). */
  commandPerson(intent: PersonIntentWire): void {
    this.post({ kind: 'person', intent });
  }

  onPersonAnswer(listener: Listener<PersonAnswer>): Unsubscribe {
    this.personListeners.add(listener);
    return () => this.personListeners.delete(listener);
  }

  /** A language model plans for this being from now on (no way back within the run); the answer comes through `onMindAnswer`. */
  useModelMind(id: number): void {
    this.post({ kind: 'mind', id });
  }

  onMindAnswer(listener: Listener<MindAnswer>): Unsubscribe {
    this.mindListeners.add(listener);
    return () => this.mindListeners.delete(listener);
  }

  /** Fires now with what is known, and again whenever the count or a failure changes. */
  onModelCalls(listener: Listener<ModelCallReport>): Unsubscribe {
    this.callListeners.add(listener);
    listener(this.calls);
    return () => this.callListeners.delete(listener);
  }

  get modelCalls(): ModelCallReport {
    return this.calls;
  }

  /** Ask main for the counter again (it is also re-read after every think call settles). */
  refreshModelCalls(): Promise<void> {
    const lab = window.lab;
    if (!lab) return Promise.resolve();
    return lab.modelCalls().then(
      (status) => {
        this.calls = { ...this.calls, status };
        emit(this.callListeners, this.calls);
      },
      () => undefined,
    );
  }

  query<R extends QueryRequest>(request: R): Promise<QueryResults[R['name']]> {
    if (this.fault) return Promise.reject(new Error(this.fault.reason));
    const reqId = ++this.reqSeq;
    return new Promise<QueryResults[R['name']]>((resolve, reject) => {
      this.pending.set(reqId, { resolve: resolve as (value: never) => void, reject });
      this.post({ kind: 'query', reqId, request });
    });
  }

  /**
   * Throw away the dead worker and start a fresh one. The caller creates the
   * world again — this only restores the channel.
   */
  restart(): void {
    if (this.disposed) return;
    this.respawn('RESTARTED');
    emit(this.faultListeners, null);
  }

  /**
   * Trade the current worker for a fresh one. Everything the old worker was
   * told — the speed, whether frames are wanted — has to be said again, because
   * the new one starts at the host's defaults and would otherwise run a world
   * at 1× under a button that says 600×.
   */
  private respawn(reason: string): void {
    try {
      this.worker.terminate();
    } catch {
      // a worker that already died has nothing to terminate
    }
    this.rejectPending(reason);
    this.expectRunning = false;
    this.worldOnWorker = false;
    this.fault = null;
    this.worker = this.attach(this.spawn());
    this.post({ kind: 'speed', mult: this.speed });
    this.post({ kind: 'frames', on: this.framesOn });
  }

  /**
   * Has the sim gone quiet? Called by the watchdog once a second; a test calls
   * it directly with a clock it controls.
   */
  checkHealth(): void {
    if (this.fault || this.disposed || !this.expectRunning) return;
    const silence = this.now() - this.lastHeard;
    if (silence > this.wedgeMs) this.fail(`the simulation stopped responding (${Math.round(silence / 1000)}s without an update)`);
  }

  dispose(): void {
    this.disposed = true;
    if (this.watchdogTimer !== 0) clearInterval(this.watchdogTimer);
    this.post({ kind: 'dispose' });
    this.worker.terminate();
    this.rejectPending('DISPOSED');
  }

  private post(command: SimCommand, transfer?: Transferable[]): void {
    if (this.fault || this.disposed) return; // nothing is listening on the other end
    this.worker.postMessage(command, transfer ?? []);
  }

  /** No answer is ever coming; a caller waiting on one would poll no further. */
  private rejectPending(message: string): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiting) waiter.reject(new Error(message));
  }

  private fail(reason: string): void {
    if (this.fault || this.disposed) return;
    this.fault = { reason, day: this.lastDay };
    this.expectRunning = false;
    this.rejectPending(reason);
    emit(this.faultListeners, this.fault);
  }

  private receive(message: SimMessage): void {
    this.lastHeard = this.now();
    switch (message.kind) {
      case 'frame':
        this.lastDay = message.day;
        emit(this.frameListeners, message);
        // Always acked, even with nothing listening: the worker's buffer pool
        // refills from these, and a swallowed frame would starve it.
        this.post({ kind: 'ack', arrays: message.arrays }, frameBuffers(message.arrays));
        break;
      case 'stats':
        this.lastDay = message.day;
        emit(this.statsListeners, message);
        break;
      case 'detail':
        emit(this.detailListeners, message.detail);
        break;
      case 'world':
        emit(this.worldListeners, message);
        break;
      case 'person-answer':
        emit(this.personListeners, { command: message.command, accepted: message.accepted, ...(message.reason !== undefined ? { reason: message.reason } : {}) });
        break;
      case 'query-result': {
        const waiter = this.pending.get(message.reqId);
        if (waiter) {
          this.pending.delete(message.reqId);
          (waiter.resolve as (value: unknown) => void)(message.result);
        }
        break;
      }
      case 'query-failed': {
        const waiter = this.pending.get(message.reqId);
        if (waiter) {
          this.pending.delete(message.reqId);
          waiter.reject(new Error(message.message));
        }
        break;
      }
      case 'restore-progress':
        emit(this.restoreListeners, { progress: { done: message.done, total: message.total } });
        break;
      case 'restore-result':
        emit(this.restoreListeners, { result: message.result });
        break;
      case 'mind-answer':
        emit(this.mindListeners, { id: message.id, accepted: message.accepted, ...(message.reason !== undefined ? { reason: message.reason } : {}) });
        break;
      case 'llm-request':
        this.forwardThink(message.reqId, message.prompt, message.input, message.worldId, message.seed);
        break;
      case 'ready':
        if (message.version !== PROTOCOL_VERSION) {
          this.fail(`the simulation speaks protocol v${message.version}, this interface speaks v${PROTOCOL_VERSION}`);
        }
        break;
      case 'error':
        this.fail(`the simulation reported: ${message.message}`);
        break;
    }
  }

  /**
   * The LLM bridge proxy. A worker has no `window.lab`, so a conscious being's
   * think request comes here, crosses the existing preload IPC (rate-limited
   * and schema-checked in main, where the key lives), and the raw text goes
   * back to the worker. Nothing about the key moves.
   *
   * Both halves are forwarded untouched: the prompt the engine composed — retry
   * feedback already appended to `prompt.user` — and the situation behind it.
   * This thread is a wire, not a party to the conversation; it must never
   * rebuild one half from the other, because a prompt rebuilt here would differ
   * from the one the run record says was sent.
   */
  private forwardThink(reqId: number, prompt: unknown, input: unknown, worldId: string, seed: string): void {
    const lab = window.lab;
    // The world travels with the pair: main rebuilds the prompt to check it,
    // and since W1-B3 a prompt's verb list comes from the world's adapter.
    // The seed only names the run in main's call log.
    const call = lab ? lab.llmComplete(prompt, input, worldId, seed) : Promise.reject(new Error('NO_BRIDGE'));
    void call.then(
      (text) => {
        this.post({ kind: 'llm-result', reqId, text });
        void this.refreshModelCalls();
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.post({ kind: 'llm-result', reqId, error: message });
        const refusal = GUARD_REFUSAL.exec(message);
        this.calls = { ...this.calls, lastFailure: { beingId: beingOf(input), message: refusal ? refusal[0] : message, refused: refusal !== null } };
        emit(this.callListeners, this.calls);
        void this.refreshModelCalls();
      },
    );
  }
}
