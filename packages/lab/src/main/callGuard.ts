import { appendFileSync, closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FireworksMindBackend, HARD_CALL_CEILING } from '@yggdrasil/engine';

/**
 * THE ONE PLACE THE LAB'S MONEY GOES OUT.
 *
 * Every HTTP request to the model provider is made through `ModelCallGuard.fetchFor`:
 * `guardedBackend` below is the only place in the lab that constructs a
 * `FireworksMindBackend`, and it always hands it this guard's fetch, so every
 * attempt — a retry is a second attempt — is counted here before it leaves.
 *
 *   <lab home>/model-calls.json    the counter: {"used": n}
 *   <lab home>/model-calls.jsonl   one line per call made
 *   <lab home>/model-calls.lock    held for the few microseconds of a count
 *
 * Rules:
 *  - The limit is `MODEL_CALL_LIMIT` (2,000), a constant. Nothing passed in — no
 *    argument, IPC message, setting or environment variable — can raise it.
 *  - The count is written to disk (atomically: temp file + rename) BEFORE the
 *    request goes out, so a crash can never lose a spent call.
 *  - No counter file = 0 calls made. A counter that cannot be read or parsed
 *    refuses every call and says so; it is never read as zero.
 *  - At the limit the provider is not called at all.
 *
 * Limits, stated plainly: deleting the counter file (or pointing the lab at a
 * different home with YGG_HOME) starts a fresh count. The guard protects
 * against the lab overspending by itself, not against someone editing its files.
 */

/** The most model calls this lab home will ever make. */
export const MODEL_CALL_LIMIT = HARD_CALL_CEILING;
export const CALL_COUNT_FILE = 'model-calls.json';
export const CALL_LOG_FILE = 'model-calls.jsonl';
export const CALL_LOCK_FILE = 'model-calls.lock';
/** How long a count waits for another lab process holding the lock before refusing. */
const LOCK_WAIT_MS = 2000;
/** A seed longer than this is not logged as given. */
const SEED_MAX = 256;

/** What the UI is told. `used` is null when the counter cannot be read; `refusal` says why a call would be refused now. */
export interface CallStatus {
  used: number | null;
  limit: number;
  refusal: string | null;
}

/** What a log line says the call was for. */
export interface CallMeta {
  seed: string | null;
  beingId: number;
  tick: number;
}

/** A call the guard refused. The provider was not called. */
export class ModelCallRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelCallRefused';
  }
}

function capReason(used: number): string {
  return `MODEL_CALL_CAP_REACHED: ${used} of the ${MODEL_CALL_LIMIT} model calls this lab allows have been made`;
}

function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A renderer-supplied seed, as the log records it. */
export function seedForLog(seed: unknown): string | null {
  return typeof seed === 'string' && seed.length <= SEED_MAX ? seed : null;
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export class ModelCallGuard {
  private tempSeq = 0;

  constructor(
    private readonly dir: string,
    /** Wall clock for the log's time and latency. Tests inject a fake. */
    private readonly clock: () => number = Date.now,
  ) {}

  private path(name: string): string {
    return join(this.dir, name);
  }

  /** How many calls have been made, and whether the next one would be refused. Reads only. */
  status(): CallStatus {
    const read = this.readCount();
    if (!read.ok) return { used: null, limit: MODEL_CALL_LIMIT, refusal: read.reason };
    return { used: read.used, limit: MODEL_CALL_LIMIT, refusal: read.used >= MODEL_CALL_LIMIT ? capReason(read.used) : null };
  }

  /**
   * Count one call, durably, or throw `ModelCallRefused` without counting.
   * Returns which call this is (1 … MODEL_CALL_LIMIT).
   */
  reserve(): number {
    return this.withLock(() => {
      const read = this.readCount();
      if (!read.ok) throw new ModelCallRefused(read.reason);
      if (read.used >= MODEL_CALL_LIMIT) throw new ModelCallRefused(capReason(read.used));
      const used = read.used + 1;
      this.writeCount(used);
      return used;
    });
  }

  /**
   * A fetch that counts the request before sending it, refuses at the limit,
   * and logs the call (time, seed, being, tick, model, the request body with
   * the prompt, the reply or the error, latency, token usage when the provider
   * returns it). Request headers are never logged; `secret`, when given, is cut
   * out of every line as well.
   */
  fetchFor(meta: CallMeta, inner: Fetch, secret?: string): Fetch {
    return async (url, init) => {
      const n = this.reserve();
      const started = this.clock();
      const request = requestBody(init);
      const line = (outcome: Record<string, unknown>): void => {
        const entry = {
          n,
          at: new Date(started).toISOString(),
          seed: meta.seed,
          beingId: meta.beingId,
          tick: meta.tick,
          model: typeof request?.['model'] === 'string' ? request['model'] : null,
          request,
          latencyMs: Math.max(0, this.clock() - started),
          ...outcome,
        };
        let text = JSON.stringify(entry);
        if (secret) text = text.split(secret).join('[redacted]');
        appendFileSync(this.path(CALL_LOG_FILE), `${text}\n`, 'utf8');
      };
      let res: Response;
      let body: string;
      try {
        res = await inner(url, init);
        body = await res.text();
      } catch (err) {
        line({ error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
      line({ status: res.status, reply: body, usage: usageOf(body) });
      // The body has been read for the log; the caller gets the same bytes.
      return new Response(body === '' ? null : body, { status: res.status, statusText: res.statusText });
    };
  }

  private readCount(): { ok: true; used: number } | { ok: false; reason: string } {
    const file = this.path(CALL_COUNT_FILE);
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return { ok: true, used: 0 };
      return { ok: false, reason: `MODEL_CALL_COUNTER_UNREADABLE: ${file} could not be read; every call is refused until it is fixed` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const used = typeof parsed === 'object' && parsed !== null ? (parsed as { used?: unknown }).used : undefined;
    if (typeof used !== 'number' || !Number.isInteger(used) || used < 0) {
      return { ok: false, reason: `MODEL_CALL_COUNTER_UNREADABLE: ${file} is not a valid counter; every call is refused until it is fixed` };
    }
    return { ok: true, used };
  }

  private writeCount(used: number): void {
    const file = this.path(CALL_COUNT_FILE);
    const temp = `${file}.${process.pid}.${(this.tempSeq += 1)}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ used, limit: MODEL_CALL_LIMIT })}\n`, 'utf8');
    renameSync(temp, file);
  }

  /**
   * Exclusive across lab processes for the duration of `body` (a read and a
   * rename). A lock that stays taken — another lab mid-count, or one left by a
   * crash — refuses the call rather than guessing.
   */
  private withLock<T>(body: () => T): T {
    const lock = this.path(CALL_LOCK_FILE);
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        closeSync(openSync(lock, 'wx'));
        break;
      } catch (err) {
        const code = errorCode(err);
        if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
          throw new ModelCallRefused(`MODEL_CALL_COUNTER_UNREADABLE: could not take ${lock} (${code ?? 'unknown error'})`);
        }
        if (Date.now() >= deadline) {
          throw new ModelCallRefused(
            `MODEL_CALL_COUNTER_LOCKED: ${lock} is held; if no other Yggdrasil Lab is running it is left over from a crash and may be deleted`,
          );
        }
        sleepSync(5);
      }
    }
    try {
      return body();
    } finally {
      try {
        unlinkSync(lock);
      } catch {
        /* already gone */
      }
    }
  }
}

/** The JSON body the backend sent (model, parameters, messages), or null. Never headers. */
function requestBody(init: RequestInit | undefined): Record<string, unknown> | null {
  if (typeof init?.body !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(init.body);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The provider's token counts, when its reply carries them. */
function usageOf(body: string): Record<string, number> | null {
  try {
    const usage = (JSON.parse(body) as { usage?: unknown }).usage;
    if (typeof usage !== 'object' || usage === null) return null;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(usage)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    return out;
  } catch {
    return null;
  }
}

/**
 * The lab's only model client: a `FireworksMindBackend` whose every request
 * goes through `guard`. Built per call, in main, from the effective key; the
 * key goes into the backend's request header and nowhere else.
 */
export function guardedBackend(
  guard: ModelCallGuard,
  options: { apiKey: string; model: string; meta: CallMeta; fetchImpl?: Fetch },
): FireworksMindBackend {
  return new FireworksMindBackend({
    apiKey: options.apiKey,
    model: options.model,
    fetchImpl: guard.fetchFor(options.meta, options.fetchImpl ?? fetch, options.apiKey) as typeof fetch,
  });
}
