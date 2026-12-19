import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildThinkPrompt,
  decodeThinkInputPlaces,
  encodeThinkInputPlaces,
  foragerAdapter,
  foragerEdges,
  HARD_CALL_CEILING,
  LlmMind,
} from '@yggdrasil/engine';
import type { ThinkInput } from '@yggdrasil/engine';
import {
  CALL_COUNT_FILE,
  CALL_LOCK_FILE,
  CALL_LOG_FILE,
  guardedBackend,
  MODEL_CALL_LIMIT,
  ModelCallGuard,
  ModelCallRefused,
  seedForLog,
} from '../src/main/callGuard.js';
import { RateLimiter } from '../src/main/ipcGuards.js';
import { llmComplete } from '../src/main/llmBridge.js';

/**
 * THE MODEL-CALL CAP (main's call guard). Nothing here has a real key or
 * touches the network: the "provider" is a fake fetch that counts the requests
 * that reach it, and the key is a made-up string handed to the real
 * `FireworksMindBackend` so the test can prove it never reaches the log.
 */

const FAKE_KEY = 'fw_FAKE-KEY-for-tests-0123456789abcdef';
const MODEL = 'accounts/test/models/not-a-real-model';
const VALID_REPLY = JSON.stringify({ goals: [], plan: [{ kind: 'Idle', durationTicks: 10 }], utterances: [] });

/** TEST DOUBLE for the provider: counts requests, keeps what each carried, answers as Fireworks does. */
function fakeProvider(reply: (n: number) => { status?: number; content?: string; raw?: string } = () => ({ content: VALID_REPLY })) {
  const seen: { url: string; headers: Record<string, string>; body: string; counterAtSend: string | null }[] = [];
  let dirForCounter = '';
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const counterFile = join(dirForCounter, CALL_COUNT_FILE);
    seen.push({
      url: String(url),
      headers: { ...(init?.headers as Record<string, string>) },
      body: String(init?.body ?? ''),
      counterAtSend: existsSync(counterFile) ? readFileSync(counterFile, 'utf8') : null,
    });
    const r = reply(seen.length);
    const body = r.raw ?? JSON.stringify({
      choices: [{ message: { content: r.content ?? VALID_REPLY } }],
      usage: { prompt_tokens: 100 + seen.length, completion_tokens: 7, total_tokens: 107 + seen.length },
    });
    return new Response(body, { status: r.status ?? 200 });
  };
  return { seen, fetchImpl, watch: (dir: string) => { dirForCounter = dir; } };
}

const PROMPT = { system: 'You are a being.', user: 'What now?' };
const INPUT = {} as ThinkInput; // `FireworksMindBackend` does not read the input

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ygg-model-calls-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function backendFor(guard: ModelCallGuard, provider: ReturnType<typeof fakeProvider>, beingId = 7, tick = 900) {
  provider.watch(dir);
  return guardedBackend(guard, { apiKey: FAKE_KEY, model: MODEL, meta: { seed: 'seed-A', beingId, tick }, fetchImpl: provider.fetchImpl });
}

function logLines(): Record<string, unknown>[] {
  const file = join(dir, CALL_LOG_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe('the cap', () => {
  it('is the engine ceiling, 2,000, a constant', () => {
    expect(MODEL_CALL_LIMIT).toBe(2000);
    expect(MODEL_CALL_LIMIT).toBe(HARD_CALL_CEILING);
  });

  it('a missing counter file is 0 calls made', () => {
    expect(new ModelCallGuard(dir).status()).toEqual({ used: 0, limit: 2000, refusal: null });
  });

  it('call 2,000 succeeds and call 2,001 is refused without calling the provider (every call made through the guard)', async () => {
    const provider = fakeProvider();
    const guard = new ModelCallGuard(dir);
    const backend = backendFor(guard, provider);
    for (let i = 1; i <= 2000; i++) await expect(backend.complete(PROMPT, INPUT)).resolves.toBe(VALID_REPLY);
    expect(provider.seen).toHaveLength(2000);
    expect(guard.status()).toEqual({ used: 2000, limit: 2000, refusal: expect.stringContaining('MODEL_CALL_CAP_REACHED') });

    await expect(backend.complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_CAP_REACHED/);
    await expect(backend.complete(PROMPT, INPUT)).rejects.toBeInstanceOf(ModelCallRefused);
    expect(provider.seen).toHaveLength(2000);
    expect(guard.status().used).toBe(2000);
    expect(logLines()).toHaveLength(2000);
  }, 300_000);

  it('the count is on disk before the request goes out', async () => {
    const provider = fakeProvider();
    const backend = backendFor(new ModelCallGuard(dir), provider);
    await backend.complete(PROMPT, INPUT);
    await backend.complete(PROMPT, INPUT);
    expect(provider.seen.map((s) => (s.counterAtSend === null ? null : (JSON.parse(s.counterAtSend) as { used: number }).used))).toEqual([1, 2]);
    // Written through a temp file and a rename: nothing half-written is left behind.
    expect(readdirSync(dir).sort()).toEqual([CALL_COUNT_FILE, CALL_LOG_FILE].sort());
  });

  it('survives a new guard on the same file', async () => {
    const provider = fakeProvider();
    const first = new ModelCallGuard(dir);
    for (let i = 0; i < 3; i++) await backendFor(first, provider).complete(PROMPT, INPUT);
    const second = new ModelCallGuard(dir);
    expect(second.status().used).toBe(3);
    await backendFor(second, provider).complete(PROMPT, INPUT);
    expect(new ModelCallGuard(dir).status().used).toBe(4);
  });

  it('a counter written by an earlier session at 2,000 refuses a fresh guard', async () => {
    writeFileSync(join(dir, CALL_COUNT_FILE), JSON.stringify({ used: 2000 }));
    const provider = fakeProvider();
    await expect(backendFor(new ModelCallGuard(dir), provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_CAP_REACHED/);
    expect(provider.seen).toHaveLength(0);
  });

  it.each([
    ['not JSON', 'garbage{'],
    ['empty', ''],
    ['a negative count', '{"used":-1}'],
    ['a count as a string', '{"used":"5"}'],
    ['a fraction', '{"used":1.5}'],
    ['no count', '{}'],
    ['an array', '[1]'],
  ])('a corrupt counter (%s) refuses every call and says so', async (_label, contents) => {
    writeFileSync(join(dir, CALL_COUNT_FILE), contents);
    const provider = fakeProvider();
    const guard = new ModelCallGuard(dir);
    expect(guard.status()).toEqual({ used: null, limit: 2000, refusal: expect.stringContaining('MODEL_CALL_COUNTER_UNREADABLE') });
    await expect(backendFor(guard, provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_COUNTER_UNREADABLE/);
    await expect(backendFor(guard, provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_COUNTER_UNREADABLE/);
    expect(provider.seen).toHaveLength(0);
    // Refused calls never touch the file: it stays as found, for a person to look at.
    expect(readFileSync(join(dir, CALL_COUNT_FILE), 'utf8')).toBe(contents);
  });

  it('a counter that is a directory (cannot be read) refuses every call', async () => {
    mkdirSync(join(dir, CALL_COUNT_FILE));
    const provider = fakeProvider();
    await expect(backendFor(new ModelCallGuard(dir), provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_COUNTER_UNREADABLE/);
    expect(provider.seen).toHaveLength(0);
  });

  it('a lock held by someone else refuses (after waiting) rather than counting blind', async () => {
    writeFileSync(join(dir, CALL_LOCK_FILE), '');
    const provider = fakeProvider();
    await expect(backendFor(new ModelCallGuard(dir), provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_COUNTER_LOCKED/);
    expect(provider.seen).toHaveLength(0);
    expect(existsSync(join(dir, CALL_COUNT_FILE))).toBe(false);
  });

  it('a failed request still counts: it went out', async () => {
    const provider = fakeProvider(() => ({ status: 500, raw: 'upstream fell over' }));
    const guard = new ModelCallGuard(dir);
    await expect(backendFor(guard, provider).complete(PROMPT, INPUT)).rejects.toThrow(/Fireworks 500: upstream fell over/);
    expect(guard.status().used).toBe(1);
    expect(logLines()).toEqual([expect.objectContaining({ n: 1, status: 500, reply: 'upstream fell over' })]);
  });

  it('a network error still counts, and is logged as the error', async () => {
    const guard = new ModelCallGuard(dir);
    const failing = async (): Promise<Response> => { throw new Error('getaddrinfo ENOTFOUND'); };
    const backend = guardedBackend(guard, { apiKey: FAKE_KEY, model: MODEL, meta: { seed: null, beingId: 1, tick: 2 }, fetchImpl: failing });
    await expect(backend.complete(PROMPT, INPUT)).rejects.toThrow('getaddrinfo ENOTFOUND');
    expect(guard.status().used).toBe(1);
    expect(logLines()).toEqual([expect.objectContaining({ n: 1, error: 'getaddrinfo ENOTFOUND' })]);
  });
});

describe('no argument, IPC message or environment variable changes the limit', () => {
  const names = ['YGG_MODEL_CALL_LIMIT', 'YGG_CALL_BUDGET', 'MODEL_CALL_LIMIT', 'YGG_LLM_RATE_PER_MIN', 'YGG_MAX_CALLS', 'HARD_CALL_CEILING'];
  afterEach(() => {
    for (const n of names) delete process.env[n];
  });

  it('environment variables are ignored', async () => {
    for (const n of names) process.env[n] = '1000000';
    writeFileSync(join(dir, CALL_COUNT_FILE), JSON.stringify({ used: 2000, limit: 1000000 }));
    const provider = fakeProvider();
    const guard = new ModelCallGuard(dir);
    expect(guard.status().limit).toBe(2000);
    await expect(backendFor(guard, provider).complete(PROMPT, INPUT)).rejects.toThrow(/MODEL_CALL_CAP_REACHED/);
    expect(provider.seen).toHaveLength(0);
  });

  it('the guard and its IPC read take nothing that could carry a limit', () => {
    const guardSource = readFileSync(join(__dirname, '../src/main/callGuard.ts'), 'utf8');
    expect(guardSource).not.toMatch(/process\.env/);
    expect(ModelCallGuard.length).toBe(1); // (dir, clock = Date.now): the clock has a default, the limit is not a parameter
    const mainSource = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8');
    // `llm:calls` is answered with no renderer argument at all.
    expect(mainSource).toMatch(/ipcMain\.handle\('llm:calls', \(\) => callGuard\?\.status\(\) \?\? null\)/);
    // The renderer's only extra on `llm:complete` is the seed, and it only names the run in the log.
    expect(mainSource).toMatch(/meta: \{ seed: seedForLog\(seed\), beingId: input\.snapshot\.id, tick: input\.worldView\.tick \}/);
  });

  it('a seed is logged only when it is a short string', () => {
    expect(seedForLog('genesis-01')).toBe('genesis-01');
    expect(seedForLog(42)).toBeNull();
    expect(seedForLog({ limit: 1e9 })).toBeNull();
    expect(seedForLog('x'.repeat(257))).toBeNull();
  });
});

describe('the one door', () => {
  it('the lab constructs a FireworksMindBackend in exactly one place, and it is the guard', () => {
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(p);
      }
    };
    walk(join(__dirname, '../src'));
    const users = files.filter((f) => /FireworksMindBackend/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/\\/g, '/').replace(/^.*\/src\//, 'src/'));
    expect(users).toEqual(['src/main/callGuard.ts']);
    const guardSource = readFileSync(join(__dirname, '../src/main/callGuard.ts'), 'utf8');
    expect(guardSource.match(/new FireworksMindBackend\(/g)).toHaveLength(1);
    expect(guardSource).toMatch(/fetchImpl: guard\.fetchFor\(/);
    // No other fetch to anywhere in main.
    for (const f of files.filter((p) => /[\\/]main[\\/]/.test(p) && !p.endsWith('callGuard.ts'))) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/\bfetch\(/);
    }
  });
});

describe('the call log', () => {
  it('has one line per call with what was sent and what came back, and nothing key-shaped', async () => {
    const provider = fakeProvider((n) => (n === 2 ? { status: 429, raw: 'slow down' } : { content: VALID_REPLY }));
    const guard = new ModelCallGuard(dir, () => 1_700_000_000_000);
    const backend = backendFor(guard, provider, 31, 4321);
    await backend.complete(PROMPT, INPUT);
    await expect(backend.complete(PROMPT, INPUT)).rejects.toThrow(/429/);
    await backend.complete(PROMPT, INPUT);
    // The key did go to the provider, in the header and only there.
    expect(provider.seen.every((s) => s.headers['Authorization'] === `Bearer ${FAKE_KEY}`)).toBe(true);
    expect(provider.seen.every((s) => !s.body.includes(FAKE_KEY))).toBe(true);

    const raw = readFileSync(join(dir, CALL_LOG_FILE), 'utf8');
    const lines = logLines();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual({
      n: 1,
      at: new Date(1_700_000_000_000).toISOString(),
      seed: 'seed-A',
      beingId: 31,
      tick: 4321,
      model: MODEL,
      request: expect.objectContaining({ model: MODEL, messages: [{ role: 'system', content: PROMPT.system }, { role: 'user', content: PROMPT.user }] }),
      latencyMs: 0,
      status: 200,
      reply: expect.stringContaining('"choices"'),
      usage: { prompt_tokens: 101, completion_tokens: 7, total_tokens: 108 },
    });
    expect(lines[1]).toMatchObject({ n: 2, status: 429, reply: 'slow down', usage: null });
    expect(lines[2]).toMatchObject({ n: 3, status: 200 });
    expect(raw).not.toContain(FAKE_KEY);
    expect(raw).not.toMatch(/fw_|Bearer|Authorization|apiKey|api_key|headers/i);
  });

  it('a reply that echoes the key is logged with the key cut out', async () => {
    const provider = fakeProvider(() => ({ status: 401, raw: `invalid key ${FAKE_KEY}` }));
    await expect(backendFor(new ModelCallGuard(dir), provider).complete(PROMPT, INPUT)).rejects.toThrow(/401/);
    const raw = readFileSync(join(dir, CALL_LOG_FILE), 'utf8');
    expect(raw).not.toContain(FAKE_KEY);
    expect(raw).toContain('invalid key [redacted]');
  });

  it('a refused call writes no log line (nothing was sent)', async () => {
    writeFileSync(join(dir, CALL_COUNT_FILE), JSON.stringify({ used: 2000 }));
    await expect(backendFor(new ModelCallGuard(dir), fakeProvider()).complete(PROMPT, INPUT)).rejects.toThrow();
    expect(existsSync(join(dir, CALL_LOG_FILE))).toBe(false);
  });
});

/**
 * The whole main-side chain a lab think takes: the engine's LlmMind (which
 * retries once) → `llm:complete`'s body → the guarded backend → the provider.
 */
describe('through llm:complete and the engine retry', () => {
  /** A think input as it crosses IPC (places written out), from the llmBridge tests' shape. */
  function wireInput(): Record<string, unknown> {
    return {
      snapshot: {
        id: 12, name: 'Gahallian #12', ageTicks: 900,
        traits: { curiosity: 50, aggression: 10, compassion: 60, ambition: 20, loyalty: 70, riskTolerance: 30 },
        needs: { hunger: 41, rest: 60, safety: 9, socialConnection: 50 },
        health: 88, sick: false, place: { x: 120, y: 240 }, inventory: { berry: 2 }, context: {},
      },
      recalledMemories: [{ tick: 10, summaryText: 'ate a berry' }],
      knowledge: [],
      relationships: new Map(),
      worldView: { tick: 900, night: false, season: 'summer', agents: [], resources: [], structures: [] },
      goals: [],
      trigger: 'periodic',
    };
  }

  function mindThroughMain(guard: ModelCallGuard, provider: ReturnType<typeof fakeProvider>): LlmMind {
    provider.watch(dir);
    const rate = new RateLimiter(100, 60_000);
    return new LlmMind(
      {
        modelId: MODEL,
        complete: (prompt, input) =>
          llmComplete(
            rate,
            (valid) => guardedBackend(guard, { apiKey: FAKE_KEY, model: MODEL, meta: { seed: 's', beingId: valid.snapshot.id, tick: valid.worldView.tick }, fetchImpl: provider.fetchImpl }),
            prompt,
            encodeThinkInputPlaces(foragerEdges.codec, input),
            foragerAdapter.id,
          ),
      },
      { world: foragerAdapter, now: () => 0 },
    );
  }

  it('a retry is a second call, counted and logged', async () => {
    const provider = fakeProvider((n) => ({ content: n === 1 ? 'not json at all' : VALID_REPLY }));
    const guard = new ModelCallGuard(dir);
    const input = decodeThinkInputPlaces(foragerEdges.codec, wireInput());
    const out = await mindThroughMain(guard, provider).complete(input);
    expect(out.plan).toEqual([{ kind: 'Idle', durationTicks: 10 }]); // the model's second reply, not the fallback
    expect(provider.seen).toHaveLength(2);
    expect(guard.status().used).toBe(2);
    const lines = logLines();
    expect(lines.map((l) => [l['n'], l['beingId'], l['tick']])).toEqual([[1, 12, 900], [2, 12, 900]]);
    // The prompt in the log is the one billed: the engine's own, then its retry.
    const user = (l: Record<string, unknown>): string => ((l['request'] as { messages: { content: string }[] }).messages[1]!.content);
    expect(user(lines[0]!)).toBe(buildThinkPrompt(input, foragerAdapter).user);
    expect(user(lines[1]!)).toContain('Your previous reply was rejected:');
  });

  it('an input carrying conversations, its own words said to all and told things passes main\'s guard and prompt rebuild, and the billed prompt has both sections', async () => {
    const provider = fakeProvider();
    const guard = new ModelCallGuard(dir);
    const input = decodeThinkInputPlaces(foragerEdges.codec, {
      ...wireInput(),
      trigger: 'conversation',
      conversations: [{ withId: 4, lines: [{ tick: 880, byYou: false, toId: 12, speechAct: 'request', text: 'Where is the water?' }, { tick: 890, byYou: true, toId: 4, speechAct: 'inform', text: 'East.' }] }],
      toldUnchecked: [{ tick: 300, speakerId: 9, fromOutside: false, text: 'Red mushrooms make you strong.', speechAct: 'inform', addressedToYou: true }],
      saidToAll: [{ tick: 870, speechAct: 'inform', text: 'Anyone hungry?' }],
    });
    await mindThroughMain(guard, provider).complete(input);
    expect(provider.seen).toHaveLength(1);
    const user = (JSON.parse(provider.seen[0]!.body) as { messages: { content: string }[] }).messages[1]!.content;
    expect(user).toContain('CONVERSATIONS WITH THOSE AROUND YOU NOW');
    expect(user).toContain('they, to you (request): "Where is the water?"');
    expect(user).toContain('OTHER THINGS YOU WERE TOLD');
    expect(user).toContain('WHAT YOU SAID TO EVERYONE NEAR (newest first):\n  - day 1 (inform): "Anyone hungry?"');
    expect(user).toBe(buildThinkPrompt(input, foragerAdapter).user);
  });

  it('at the cap the being gets its built-in plan; the provider is never called and nothing is counted', async () => {
    writeFileSync(join(dir, CALL_COUNT_FILE), JSON.stringify({ used: 2000 }));
    const provider = fakeProvider();
    const guard = new ModelCallGuard(dir);
    const out = await mindThroughMain(guard, provider).complete(decodeThinkInputPlaces(foragerEdges.codec, wireInput()));
    expect(Array.isArray(out.plan)).toBe(true); // the reflex fallback's decision
    expect(provider.seen).toHaveLength(0);
    expect(guard.status().used).toBe(2000);
    expect(existsSync(join(dir, CALL_LOG_FILE))).toBe(false);
  });
});
