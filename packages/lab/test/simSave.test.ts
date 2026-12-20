import { describe, expect, it, vi } from 'vitest';
import { fingerprintOf } from '@yggdrasil/engine';
import type { DecisionRecord, RunSave, SimEvent } from '@yggdrasil/engine';
import { HIDDEN_TABLE_FILE, SimHost, type HostPort } from '../src/renderer/sim/host.js';
import { interactionOf } from '../src/renderer/sim/inspection.js';
import type { ExportFile, RestoreOutcome, SimCommand, SimMessage } from '../src/renderer/sim/protocol.js';

/**
 * SAVE, RESTORE AND EXPORT through the sim worker's host
 * (docs/unified-lab/SAVE-EXPORT-2026-12-19.md). A FAKE MAIN stands in for the
 * preload bridge where a model is involved: it answers each `llm-request` with
 * scripted test words. Nothing here has a key and nothing is called.
 */

vi.setConfig({ testTimeout: 300_000 });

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

function boot(llm: { model: string } | null = null): { host: SimHost; port: Recorder; advance: (ms: number) => void } {
  const port = new Recorder();
  let t = 1000;
  const host = new SimHost(port, () => t);
  host.handle({ kind: 'create', seed: 'save-01', population: 2, llm, groundBlockM: 0.75, unknownSeed: 'save-um' });
  return { host, port, advance: (ms) => { t += ms; } };
}

const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Requests the fake main has answered (each once). */
const answered = new WeakSet<object>();

/** Run at 2400× for `pumps` slices; a fake main answers every model request not yet answered with `reply`. */
async function run(host: SimHost, port: Recorder, advance: (ms: number) => void, pumps: number, reply?: (req: Extract<SimMessage, { kind: 'llm-request' }>) => string): Promise<void> {
  host.handle({ kind: 'speed', mult: 2400 });
  host.handle({ kind: 'run', running: true });
  for (let i = 0; i < pumps; i++) {
    advance(16);
    host.pump();
    if (reply) {
      for (const req of port.all('llm-request')) {
        if (answered.has(req)) continue;
        answered.add(req);
        host.handle({ kind: 'llm-result', reqId: req.reqId, text: reply(req) } as SimCommand);
      }
    }
    await tick();
  }
  host.handle({ kind: 'run', running: false });
}

/** The answer to a query, once the host has posted it. */
async function ask<T>(host: SimHost, port: Recorder, request: Extract<SimCommand, { kind: 'query' }>['request']): Promise<T> {
  const reqId = 1000 + port.messages.length;
  host.handle({ kind: 'query', reqId, request });
  for (let i = 0; i < 200; i++) {
    const answer = port.messages.find((m) => (m.kind === 'query-result' || m.kind === 'query-failed') && m.reqId === reqId);
    if (answer?.kind === 'query-result') return answer.result as T;
    if (answer?.kind === 'query-failed') throw new Error(answer.message);
    await tick();
  }
  throw new Error('no answer');
}

async function restoreOn(save: unknown, llm: { model: string } | null = null): Promise<{ host: SimHost; port: Recorder; advance: (ms: number) => void; result: RestoreOutcome }> {
  const port = new Recorder();
  let t = 5000;
  const host = new SimHost(port, () => t);
  host.handle({ kind: 'restore', save, llm });
  for (let i = 0; i < 100_000; i++) {
    const done = port.last('restore-result');
    if (done) return { host, port, advance: (ms) => { t += ms; }, result: done.result };
    await tick();
  }
  throw new Error('the restore never ended');
}

/** The person's scripted session: enter beside an unknown material's node, gather it, dig, walk, speak. */
async function personSession(host: SimHost, port: Recorder, advance: (ms: number) => void): Promise<number> {
  const exp = host.experiment!;
  const material = exp.discoveryReport()!.materials[0]!;
  const node = exp.resourceNodes().find((n) => n.kind === material.source)!;
  host.handle({ kind: 'enter', x: node.x + 0.6, y: node.y });
  const pid = [...exp.people][0]!;
  host.handle({ kind: 'person', intent: { kind: 'Gather', targetId: node.id } });
  await run(host, port, advance, 6);
  const at = exp.world.getEntity(pid)!.components['Transform2D'] as { x: number; y: number };
  host.handle({ kind: 'person', intent: { kind: 'Dig', x: at.x + 0.75, y: at.y } });
  await run(host, port, advance, 6);
  host.handle({ kind: 'person', intent: { kind: 'MoveTo', x: at.x - 2, y: at.y } });
  await run(host, port, advance, 10);
  host.handle({ kind: 'person', intent: { kind: 'Speak', text: 'Hello, anyone?' } });
  await run(host, port, advance, 40);
  return pid;
}

describe('save and restore through the worker', () => {
  it('a scripted person sequence: saved, restored on a fresh host, verified identical — hole, inventory and fingerprint', async () => {
    const { host, port, advance } = boot();
    const pid = await personSession(host, port, advance);
    const exp = host.experiment!;
    expect(exp.groundEdits().length).toBeGreaterThan(0);
    const saved = await ask<{ ok: true; content: string; tick: number } | { ok: false; reason: string }>(host, port, { name: 'save', host: 'test-lab' });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.tick).toBe(exp.tick);
    const save = JSON.parse(saved.content) as RunSave;
    expect(save.options).toMatchObject({ seed: 'save-01', agentCount: 2, sharedGround: true, conversation: true, groundCellSize: 0.75, unknownMaterials: { seed: 'save-um' } });
    expect(save.model).toBeNull();

    const restored = await restoreOn(save);
    expect(restored.result).toMatchObject({ status: 'verified', tick: exp.tick, modelDriven: [], liveModel: false });
    const copy = restored.host.experiment!;
    expect(fingerprintOf(copy)).toBe(fingerprintOf(exp));
    expect(copy.groundEdits()).toEqual(exp.groundEdits());
    expect(copy.agentBody(pid)!.inventory).toEqual(exp.agentBody(pid)!.inventory);
    // The restored world is announced with the person's body in it, and the hole goes out in the first frame.
    expect(restored.port.last('world')).toBeDefined();
    const frame = restored.port.last('frame')!;
    expect(frame.person?.id).toBe(pid);
    expect(frame.groundAll).toBe(true);
    expect(frame.ground.length).toBe(exp.groundEdits().length);
    expect(restored.port.all('restore-progress').length).toBeGreaterThan(0);
  });

  it('a save with one command removed is refused, both fingerprints given, and no world is offered', async () => {
    const { host, port, advance } = boot();
    await personSession(host, port, advance);
    const saved = await ask<{ ok: true; content: string }>(host, port, { name: 'save', host: 'test-lab' });
    const save = JSON.parse(saved.content) as RunSave;
    const dig = save.inputs.findIndex((i) => i.kind === 'person' && i.entry.action === 'command' && i.entry.intent['kind'] === 'Dig');
    const restored = await restoreOn({ ...save, inputs: save.inputs.filter((_, i) => i !== dig) });
    expect(restored.result.status).toBe('refused');
    if (restored.result.status !== 'refused') return;
    expect(restored.result.expected!.fingerprint).toBe(save.check.fingerprint);
    expect(restored.result.got!.fingerprint).not.toBe(save.check.fingerprint);
    expect(restored.host.experiment).toBeNull();
    expect(restored.port.all('world')).toHaveLength(0);
  });

  it('a file that is not a valid save is refused before anything runs', async () => {
    const restored = await restoreOn({ format: 'yggdrasil-run-save', version: 2 });
    expect(restored.result).toMatchObject({ status: 'refused', expected: null });
    expect(restored.host.experiment).toBeNull();
  });
});

describe('a run with a model-driven being', () => {
  const reply = (req: Extract<SimMessage, { kind: 'llm-request' }>): string => {
    const t = (req.input as { worldView: { tick: number } }).worldView.tick;
    return JSON.stringify({ goals: [], plan: [{ kind: 'Idle', durationTicks: 5 }], utterances: [{ speechAct: 'inform', text: `TEST-DOUBLE WORDS ${t}` }], thought: 'test thought' });
  };

  it('is replayed from its recorded replies with ZERO model requests, verified; new thinks then go to the model', async () => {
    const { host, port, advance } = boot({ model: 'test/fake-model' });
    const id = port.last('stats')!.minds[0]!.id;
    host.handle({ kind: 'mind', id });
    await run(host, port, advance, 120, reply);
    expect(port.all('llm-request').length).toBeGreaterThan(2);
    const saved = await ask<{ ok: true; content: string; tick: number }>(host, port, { name: 'save', host: 'test-lab' });
    expect(saved.ok).toBe(true);
    const save = JSON.parse(saved.content) as RunSave;
    expect(save.model).toEqual({ modelId: 'test/fake-model' });
    expect(save.thinks.length).toBe(port.all('llm-request').length);
    expect(JSON.stringify(save)).not.toMatch(/"system"|"user"|"prompt"/); // no prompt text: only the replies

    const restored = await restoreOn(save, { model: 'test/fake-model' });
    expect(restored.port.all('llm-request')).toHaveLength(0);
    expect(restored.result).toMatchObject({ status: 'verified', tick: saved.tick, modelDriven: [id], liveModel: true });
    expect(fingerprintOf(restored.host.experiment!)).toBe(fingerprintOf(host.experiment!));
    // The restored transcript marks the model's words as the model's, as the live run did.
    const before = await ask<{ files: ExportFile[] }>(host, port, { name: 'export', reveal: false, host: 'test-lab' });
    const after = await ask<{ files: ExportFile[] }>(restored.host, restored.port, { name: 'export', reveal: false, host: 'test-lab' });
    const lines = (r: { files: ExportFile[] }): string => r.files.find((f) => f.name === 'conversation.jsonl')!.content;
    expect(lines(after)).toBe(lines(before));
    expect(lines(before)).toContain('"source":"model"');

    await run(restored.host, restored.port, restored.advance, 120, reply);
    expect(restored.port.all('llm-request').length).toBeGreaterThan(0);
  });

  it('restored without a key: verified, the being stays model-driven, and no request is made during the replay', async () => {
    const { host, port, advance } = boot({ model: 'test/fake-model' });
    const id = port.last('stats')!.minds[1]!.id;
    host.handle({ kind: 'mind', id });
    await run(host, port, advance, 80, reply);
    const saved = await ask<{ ok: true; content: string }>(host, port, { name: 'save', host: 'test-lab' });
    const restored = await restoreOn(JSON.parse(saved.content), null);
    expect(restored.result).toMatchObject({ status: 'verified', modelDriven: [id], liveModel: false });
    expect(restored.port.all('llm-request')).toHaveLength(0);
  });
});

describe('export', () => {
  async function exported(reveal: boolean): Promise<{ files: ExportFile[]; counts: { utterances: number; decisions: number; interactions: number }; host: SimHost }> {
    const { host, port, advance } = boot();
    const exp = host.experiment!;
    // Counted independently of the host, from the run itself, from before the first tick.
    const counts = { utterances: 0, decisions: 0, interactions: 0 };
    exp.bus.on((e: SimEvent) => {
      if (e.type === 'UtteranceSpoken') counts.utterances++;
      if (interactionOf(e)) counts.interactions++;
    });
    exp.onDecision((_r: DecisionRecord) => {
      counts.decisions++;
    });
    await personSession(host, port, advance);
    const r = await ask<{ files: ExportFile[] }>(host, port, { name: 'export', reveal, host: 'test-lab' });
    return { files: r.files, counts, host };
  }

  it('every file parses line by line and its counts match the run', async () => {
    const { files, counts, host } = await exported(false);
    const exp = host.experiment!;
    const byName = new Map(files.map((f) => [f.name, f.content]));
    expect([...byName.keys()]).toEqual(['manifest.json', 'decisions.jsonl', 'interactions.jsonl', 'conversation.jsonl', 'ground-edits.jsonl', 'person-log.jsonl', 'beings.json', 'discovery.json']);
    const rows = (name: string): unknown[] => byName.get(name)!.split('\n').filter((l) => l.length > 0).map((l) => JSON.parse(l) as unknown);
    expect(rows('decisions.jsonl')).toHaveLength(counts.decisions);
    expect(rows('interactions.jsonl')).toHaveLength(counts.interactions);
    expect(rows('conversation.jsonl')).toHaveLength(counts.utterances);
    expect(rows('ground-edits.jsonl')).toEqual(exp.groundEdits().map((c) => ({ x: c.x, y: c.y, dug: c.dug, placed: [...c.placed] })));
    expect(rows('person-log.jsonl')).toEqual(exp.personLog());
    const beings = JSON.parse(byName.get('beings.json')!) as { id: number; person: boolean }[];
    expect(beings.map((b) => b.id)).toEqual([...exp.agentIds, ...exp.people]);
    const manifest = JSON.parse(byName.get('manifest.json')!) as { run: { ticksCovered: { to: number }; options: { seed: string } }; hiddenTable: string; modelCalls: string; files: { name: string; entries: number; dropped?: number }[] };
    expect(manifest.run.ticksCovered.to).toBe(exp.tick);
    expect(manifest.run.options.seed).toBe('save-01');
    expect(manifest.hiddenTable).toMatch(/^withheld/);
    expect(manifest.modelCalls).toMatch(/without a model/);
    expect(manifest.files.find((f) => f.name === 'decisions.jsonl')).toMatchObject({ entries: counts.decisions, dropped: 0 });
    expect(rows('conversation.jsonl').some((l) => (l as { source: string }).source === 'person (body in the run)')).toBe(true);
  });

  it('the hidden table is in no file when reveal is off, and only in its own file when on', async () => {
    const hidden = /hungerRelief|sickTicks|"effect"|"truth"/;
    const off = await exported(false);
    for (const f of off.files) expect(f.content, f.name).not.toMatch(hidden);
    expect(off.files.map((f) => f.name)).not.toContain(HIDDEN_TABLE_FILE);
    const on = await exported(true);
    for (const f of on.files) {
      if (f.name === HIDDEN_TABLE_FILE) expect(f.content).toMatch(/hungerRelief/);
      else expect(f.content, f.name).not.toMatch(hidden);
    }
    expect(on.files.map((f) => f.name)).toContain(HIDDEN_TABLE_FILE);
  });
});
