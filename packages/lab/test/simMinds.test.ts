import { afterEach, describe, expect, it } from 'vitest';
import { SimHost, type HostPort } from '../src/renderer/sim/host.js';
import { SimClient, type WorkerLike } from '../src/renderer/sim/client.js';
import type { SimCommand, SimMessage } from '../src/renderer/sim/protocol.js';
import { cadence, callsRefusal, modelCallsLine, modelControl, TICKS_PER_SECOND_AT_1X } from '../src/renderer/minds.js';
import { TICKS_PER_SECOND_AT_1X as HOST_TICKS_PER_SECOND } from '../src/renderer/sim/host.js';

/**
 * Switching a being to the language model, end to end through the sim worker's
 * host, with a FAKE MAIN standing in for the preload bridge: it answers every
 * `llm-request` itself. Nothing here has a key and nothing is called. The
 * fake's replies are scripted test words, never shown as a model's anywhere
 * but in this test.
 */

class Recorder implements HostPort {
  readonly messages: SimMessage[] = [];
  post(message: SimMessage): void {
    this.messages.push(message);
  }
  all<K extends SimMessage['kind']>(kind: K): Extract<SimMessage, { kind: K }>[] {
    return this.messages.filter((m): m is Extract<SimMessage, { kind: K }> => m.kind === kind);
  }
  last<K extends SimMessage['kind']>(kind: K): Extract<SimMessage, { kind: K }> | undefined {
    const all = this.all(kind);
    return all[all.length - 1];
  }
}

const SEED = 'minds-01';

function boot(llm: { model: string } | null): { host: SimHost; port: Recorder; advance: (ms: number) => void } {
  const port = new Recorder();
  let t = 1000;
  const host = new SimHost(port, () => t);
  host.handle({ kind: 'create', seed: SEED, population: 12, llm, groundBlockM: null });
  return { host, port, advance: (ms) => { t += ms; } };
}

/** The fake main: answers each request not yet answered, with `reply`, then lets the engine take the answer in. */
async function runWithFakeMain(
  host: SimHost,
  port: Recorder,
  advance: (ms: number) => void,
  pumps: number,
  reply: (req: Extract<SimMessage, { kind: 'llm-request' }>) => { text: string } | { error: string },
): Promise<void> {
  let answered = 0;
  host.handle({ kind: 'speed', mult: 2400 });
  host.handle({ kind: 'run', running: true });
  for (let i = 0; i < pumps; i++) {
    advance(16);
    host.pump();
    const reqs = port.all('llm-request');
    for (; answered < reqs.length; answered++) {
      const req = reqs[answered]!;
      host.handle({ kind: 'llm-result', reqId: req.reqId, ...reply(req) } as SimCommand);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('switching a being to the language model', () => {
  it('everyone starts on the built-in policy', () => {
    const { port } = boot({ model: 'test/fake-model' });
    const stats = port.last('stats')!;
    expect(stats.minds.length).toBe(12);
    expect(stats.minds.every((m) => !m.model && !m.thinking && m.thought === null)).toBe(true);
    expect(stats.minds.every((m) => m.thinkEvery >= 70 && m.thinkEvery <= 180)).toBe(true);
    expect(port.all('llm-request')).toHaveLength(0);
  });

  it('is refused in a run built without a model', () => {
    const { host, port } = boot(null);
    const id = port.last('stats')!.minds[0]!.id;
    host.handle({ kind: 'mind', id });
    expect(port.last('mind-answer')).toEqual({ kind: 'mind-answer', id, accepted: false, reason: 'no-model-in-this-run' });
    expect(port.last('stats')!.minds.every((m) => !m.model)).toBe(true);
  });

  it('produces llm-requests for that being only, carrying the seed; its words are marked as the model\'s and no one else\'s are', async () => {
    const { host, port, advance } = boot({ model: 'test/fake-model' });
    const id = port.last('stats')!.minds[3]!.id;
    host.handle({ kind: 'mind', id });
    expect(port.last('mind-answer')).toEqual({ kind: 'mind-answer', id, accepted: true });
    host.handle({ kind: 'mind', id });
    expect(port.last('mind-answer')).toMatchObject({ accepted: false, reason: 'already-model-driven' });

    let n = 0;
    await runWithFakeMain(host, port, advance, 160, () => ({
      text: JSON.stringify({ goals: [], plan: [{ kind: 'Idle', durationTicks: 5 }], utterances: [{ speechAct: 'inform', text: `TEST-DOUBLE WORDS ${++n}` }], thought: `test thought ${n}` }),
    }));

    const reqs = port.all('llm-request');
    expect(reqs.length).toBeGreaterThan(2);
    for (const r of reqs) {
      expect((r.input as { snapshot: { id: number } }).snapshot.id).toBe(id);
      expect(r.seed).toBe(SEED);
    }
    const stats = port.last('stats')!;
    const row = stats.minds.find((m) => m.id === id)!;
    expect(row.model).toBe(true);
    expect(row.thought).toMatch(/^test thought \d+$/);
    expect(stats.minds.filter((m) => m.model).map((m) => m.id)).toEqual([id]);

    const speech = port.all('stats').flatMap((s) => s.newFeed).filter((f) => f.kind === 'speech');
    const fromModel = speech.filter((f) => f.text.startsWith('TEST-DOUBLE WORDS'));
    expect(fromModel.length).toBeGreaterThan(0);
    for (const f of fromModel) expect(f).toMatchObject({ whoId: id, source: 'model' });
    for (const f of speech.filter((s) => !s.text.startsWith('TEST-DOUBLE WORDS'))) expect(f.source).toBe('policy');
  });

  it('a call refused by the cap: retried once, then the being carries on under its built-in policy and asks again at its next think', async () => {
    const { host, port, advance } = boot({ model: 'test/fake-model' });
    const id = port.last('stats')!.minds[1]!.id;
    host.handle({ kind: 'mind', id });
    const refusal = "Error invoking remote method 'llm:complete': Error: MODEL_CALL_CAP_REACHED: 2000 of the 2000 model calls this lab allows have been made";
    await runWithFakeMain(host, port, advance, 200, () => ({ error: refusal }));

    const exp = host.experiment!;
    const reqs = port.all('llm-request');
    // Two requests per think (the attempt and the engine's one retry), and more than one think.
    expect(reqs.length).toBeGreaterThanOrEqual(4);
    const ticks = reqs.map((r) => (r.input as { worldView: { tick: number } }).worldView.tick);
    expect(new Set(ticks).size).toBeLessThan(ticks.length);
    expect(exp.thinkPending(id)).toBe(false);
    expect(exp.agentBody(id)?.alive).toBe(true);
    const row = port.last('stats')!.minds.find((m) => m.id === id)!;
    expect(row).toMatchObject({ model: true, thinking: false, thought: null });
    // Nothing it said is marked as a model's.
    expect(port.all('stats').flatMap((s) => s.newFeed).some((f) => f.source === 'model')).toBe(false);
  });
});

describe('what a being was told by the person', () => {
  it('is marked as the person\'s words in the detail, never as a being\'s', async () => {
    const { host, port, advance } = boot(null);
    const exp = host.experiment!;
    const id = port.last('stats')!.minds[0]!.id;
    const at = exp.world.getEntity(id)!.components['Transform2D'] as { x: number; y: number };
    host.handle({ kind: 'enter', x: at.x + 1.5, y: at.y });
    expect(port.last('person-answer')).toMatchObject({ command: 'enter', accepted: true });
    host.handle({ kind: 'person', intent: { kind: 'Speak', text: 'the ford is shallow', targetId: id } });
    await runWithFakeMain(host, port, advance, 5, () => ({ error: 'unused' }));
    host.handle({ kind: 'query', reqId: 1, request: { name: 'detail', id } });
    const detail = port.last('query-result')!.result as { told: { text: string; byYourBody?: true; addressedToYou: boolean }[] };
    expect(detail.told).toEqual([expect.objectContaining({ text: 'the ford is shallow', byYourBody: true, addressedToYou: true })]);
  });
});

/** A worker that records what the client sends it. */
class FakeWorker implements WorkerLike {
  readonly sent: SimCommand[] = [];
  onmessage: ((event: { data: SimMessage }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  postMessage(message: unknown): void {
    this.sent.push(message as SimCommand);
  }
  terminate(): void {}
}

describe('the client: a refused call is a visible state', () => {
  const g = globalThis as { window?: unknown };
  afterEach(() => {
    delete g.window;
  });

  it('reports the refusal, for which being, and re-reads the counter from main', async () => {
    const calls: unknown[][] = [];
    g.window = {
      lab: {
        llmComplete: (...args: unknown[]) => {
          calls.push(args);
          return Promise.reject(new Error("Error invoking remote method 'llm:complete': Error: MODEL_CALL_CAP_REACHED: 2000 of the 2000 model calls this lab allows have been made"));
        },
        modelCalls: () => Promise.resolve({ used: 2000, limit: 2000, refusal: 'MODEL_CALL_CAP_REACHED: …' }),
      },
    };
    const worker = new FakeWorker();
    const client = new SimClient({ spawn: () => worker, watchdog: false });
    const reports: unknown[] = [];
    client.onModelCalls((r) => reports.push(r));
    worker.onmessage?.({ data: { kind: 'llm-request', reqId: 4, prompt: { system: 's', user: 'u' }, input: { snapshot: { id: 9 } }, worldId: 'w', seed: 'seed-X' } });
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual([[{ system: 's', user: 'u' }, { snapshot: { id: 9 } }, 'w', 'seed-X']]);
    expect(worker.sent.find((c) => c.kind === 'llm-result')).toMatchObject({ reqId: 4, error: expect.stringContaining('MODEL_CALL_CAP_REACHED') });
    expect(client.modelCalls).toEqual({
      status: { used: 2000, limit: 2000, refusal: 'MODEL_CALL_CAP_REACHED: …' },
      lastFailure: { beingId: 9, refused: true, message: 'MODEL_CALL_CAP_REACHED: 2000 of the 2000 model calls this lab allows have been made' },
    });
    expect(modelCallsLine(client.modelCalls)).toBe('model calls: 2,000 of 2,000 used');
    expect(callsRefusal(client.modelCalls)).toBe('all 2,000 model calls this lab allows have been made');
    expect(modelControl({ hasKey: true, runHasModel: true, calls: client.modelCalls })).toEqual({ enabled: false, reason: 'all 2,000 model calls this lab allows have been made' });
    expect(reports.length).toBeGreaterThanOrEqual(2);
    client.dispose();
  });
});

describe('the words the minds panel uses', () => {
  it('the control is disabled, with its reason, without a key or without a model in the run', () => {
    const fresh = { status: { used: 0, limit: 2000, refusal: null }, lastFailure: null };
    expect(modelControl({ hasKey: false, runHasModel: false, calls: fresh })).toEqual({ enabled: false, reason: 'no API key is saved, so no language model can be called' });
    expect(modelControl({ hasKey: true, runHasModel: false, calls: fresh }).enabled).toBe(false);
    expect(modelControl({ hasKey: true, runHasModel: true, calls: fresh })).toEqual({ enabled: true, reason: null });
    expect(modelCallsLine(fresh)).toBe('model calls: 0 of 2,000 used');
    expect(modelCallsLine({ status: { used: null, limit: 2000, refusal: 'MODEL_CALL_COUNTER_UNREADABLE: x' }, lastFailure: null })).toMatch(/cannot be read — every call is refused/);
  });

  it('cadence is computed from the lab clock: one call per interval, per minute at the current speed', () => {
    expect(TICKS_PER_SECOND_AT_1X).toBe(HOST_TICKS_PER_SECOND);
    // 180-tick interval at 1×: 20 ticks a minute → 1/9 call a minute; at 2400×: 800 ticks/s → 266.7 calls a minute.
    expect(cadence(180, 1).perMinute).toBeCloseTo(20 / 180, 9);
    expect(cadence(180, 2400).perMinute).toBeCloseTo((800 * 60) / 180, 6);
    expect(cadence(70, 1).ticks).toBe(70);
  });
});
