import { describe, expect, it, vi } from 'vitest';
import { Experiment, JournaledBackend, RUN_SAVE_VERSION, buildRunSave, parseRunSave, replayRun } from '../src/index.js';
import type { ExperimentOptions, IMindBackend, RunSave, ThinkInput, ThinkPrompt } from '../src/index.js';
import { fingerprintOf } from './fingerprint.js';

/**
 * SAVE AND RESTORE BY REPLAY (`runner/replay.ts`). A save holds the options,
 * the inputs from outside and the model calls; a restore replays them and must
 * reach the saved fingerprint, or be refused. Every model below is a TEST
 * DOUBLE defined in this file — a script, not a language model.
 */

vi.setConfig({ testTimeout: 300_000 });

/** The lab's own settings: shared ground at 0.75 m, movement by the ground, conversation, unknown materials. */
const LAB_LIKE: Omit<ExperimentOptions, 'seed'> = {
  agentCount: 4,
  sharedGround: true,
  groundCellSize: 0.75,
  groundBlockHeight: 0.75,
  groundMovement: true,
  conversation: true,
  unknownMaterials: { seed: 'replay-um' },
};

function macrotask(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Through JSON and the reader, as a save file would come back from disk. */
function throughDisk(save: RunSave): RunSave {
  const read = parseRunSave(JSON.parse(JSON.stringify(save)));
  if (!read.ok) throw new Error(read.reason);
  return read.save;
}

function positionOf(exp: Experiment, id: number): { x: number; y: number } {
  return exp.world.getEntity(id)!.components['Transform2D'] as { x: number; y: number };
}

/** A person's session: enter beside a node of an unknown material, walk, gather, dig, place, give, speak. */
function personSession(exp: Experiment): { pid: number; script: (at: number) => void } {
  const material = exp.discoveryReport()!.materials[0]!;
  const node = exp.resourceNodes().find((n) => n.kind === material.source)!;
  let pid = -1;
  const script = (at: number): void => {
    const p = pid >= 0 ? positionOf(exp, pid) : { x: 0, y: 0 };
    if (at === 40) pid = exp.embodyPerson({ x: node.x + 0.6, y: node.y })!;
    if (at === 60) exp.commandPerson(pid, { kind: 'Gather', targetId: node.id });
    if (at === 140) exp.commandPerson(pid, { kind: 'MoveTo', x: p.x + 2.5, y: p.y });
    if (at === 260) exp.commandPerson(pid, { kind: 'Dig', x: p.x + 0.8, y: p.y });
    if (at === 300) {
      const carried = (['stone', 'clay'] as const).find((k) => (exp.agentBody(pid)!.inventory[k] ?? 0) > 0) ?? 'stone';
      exp.commandPerson(pid, { kind: 'Place', x: p.x - 0.8, y: p.y, objectKind: carried });
    }
    if (at === 340) exp.commandPerson(pid, { kind: 'Give', targetId: exp.agentIds[0]!, objectKind: material.name });
    if (at === 380) exp.commandPerson(pid, { kind: 'Speak', text: 'Is this good to eat?' });
    if (at === 420) exp.sayAt('A voice from outside.', p.x, p.y);
  };
  return { get pid() { return pid; }, script };
}

/** Advance tick by tick, calling `script` with the tick before each step. */
function runScripted(exp: Experiment, to: number, script: (at: number) => void): void {
  while (exp.tick < to) {
    script(exp.tick);
    exp.advance(1);
  }
}

describe('(S3) a run with a person and unknown materials, saved at an arbitrary tick', () => {
  const SAVE_TICK = 733;
  const options: ExperimentOptions = { seed: 'replay-person', ...LAB_LIKE };

  function savedRun(): { exp: Experiment; save: RunSave; session: ReturnType<typeof personSession> } {
    const exp = new Experiment(options);
    const session = personSession(exp);
    runScripted(exp, SAVE_TICK, session.script);
    return { exp, save: throughDisk(buildRunSave(exp, null, 'engine-test')), session };
  }

  it('restores to the same fingerprint, and both runs stay identical with the same further inputs', async () => {
    const { exp, save, session } = savedRun();
    // Not vacuous: the person entered, gathered, dug, placed and spoke.
    const acts = save.inputs.flatMap((i) => (i.kind === 'person' && i.entry.action === 'command' ? [String(i.entry.intent['kind'])] : []));
    expect(acts).toEqual(['Gather', 'MoveTo', 'Dig', 'Place', 'Give', 'Speak']);
    expect(save.inputs.map((i) => i.kind)).toContain('say');
    expect(exp.groundEdits().length).toBeGreaterThan(0);
    expect(Object.keys(exp.agentBody(session.pid)!.inventory).length).toBeGreaterThan(0);

    const restored = await replayRun(save);
    expect(restored.status).toBe('verified');
    if (restored.status !== 'verified') return;
    const copy = restored.exp;
    expect(fingerprintOf(copy)).toBe(fingerprintOf(exp));
    expect(copy.groundEdits()).toEqual(exp.groundEdits());
    expect(copy.agentBody(session.pid)!.inventory).toEqual(exp.agentBody(session.pid)!.inventory);

    // The same further inputs on both: a walk, a gather, words, then the person leaves.
    const further = (run: Experiment) => (at: number): void => {
      const p = run.people.size > 0 ? positionOf(run, session.pid) : null;
      if (at === SAVE_TICK + 20 && p) run.commandPerson(session.pid, { kind: 'MoveTo', x: p.x - 3, y: p.y + 1 });
      if (at === SAVE_TICK + 200 && p) run.commandPerson(session.pid, { kind: 'Speak', text: 'Goodbye.' });
      if (at === SAVE_TICK + 260) run.removePerson(session.pid);
    };
    runScripted(exp, SAVE_TICK + 900, further(exp));
    runScripted(copy, SAVE_TICK + 900, further(copy));
    expect(exp.people.size).toBe(0);
    expect(fingerprintOf(copy)).toBe(fingerprintOf(exp));
    expect(copy.personLog()).toEqual(exp.personLog());

    // And a save of the restored run restores too (its input log was rebuilt by the replay).
    const again = await replayRun(throughDisk(buildRunSave(copy, null, 'engine-test')));
    expect(again.status).toBe('verified');
  });

  it('a save with one command removed is refused with both fingerprints', async () => {
    const { save } = savedRun();
    const dig = save.inputs.findIndex((i) => i.kind === 'person' && i.entry.action === 'command' && i.entry.intent['kind'] === 'Dig');
    expect(dig).toBeGreaterThanOrEqual(0);
    const tampered: RunSave = { ...save, inputs: save.inputs.filter((_, i) => i !== dig) };
    const result = await replayRun(throughDisk(tampered));
    expect(result.status).toBe('refused');
    if (result.status !== 'refused') return;
    expect(result.got).not.toBeNull();
    expect(result.got!.fingerprint).not.toBe(result.expected.fingerprint);
    expect(result.problems.some((p) => p.startsWith('fingerprint: saved '))).toBe(true);  });

  it('a save of another format version, or with an unknown field, is refused when read', () => {
    const { save } = savedRun();
    const json = JSON.parse(JSON.stringify(save)) as Record<string, unknown>;
    const other = parseRunSave({ ...json, version: RUN_SAVE_VERSION + 1 });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.reason).toContain('save.version');
    const extra = parseRunSave({ ...json, note: 'hello' });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.reason).toContain('unknown field "note"');
    const deep = JSON.parse(JSON.stringify(save)) as { inputs: Record<string, unknown>[] };
    deep.inputs[0]!['extra'] = 1;
    expect(parseRunSave(deep).ok).toBe(false);
  });

  it('a run that used an intervention the input log does not keep is not saved', () => {
    const exp = new Experiment(options);
    exp.advance(10);
    exp.grantItems(exp.agentIds[0]!, { stone: 2 });
    expect(() => buildRunSave(exp, null, 'engine-test')).toThrow(/grantItems/);
  });
});

/**
 * TEST DOUBLE: holds every call until the test answers it. Its answer depends
 * only on the being and the tick the think was asked at, so a second double
 * driven the same way answers the same.
 */
class HeldDouble implements IMindBackend {
  readonly modelId = 'test/held-double';
  calls = 0;
  private waiting: { being: number; tick: number; resolve: (raw: string) => void; reject: (e: Error) => void }[] = [];

  complete(_prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    this.calls++;
    return new Promise<string>((resolve, reject) => this.waiting.push({ being: input.snapshot.id, tick: input.worldView.tick, resolve, reject }));
  }

  answerAll(): void {
    const now = this.waiting;
    this.waiting = [];
    for (const w of now) {
      const k = w.being + w.tick;
      if (k % 5 === 0) w.reject(new Error('TEST DOUBLE: refused'));
      else if (k % 7 === 0) w.resolve('TEST DOUBLE: not a reply');
      else w.resolve(JSON.stringify({ goals: [], plan: [], utterances: [{ speechAct: 'inform', text: `TEST DOUBLE words for tick ${w.tick}` }] }));
    }
  }
}

describe('(S1) a run with model-driven beings is replayed from its recorded replies', () => {
  const options: ExperimentOptions = { seed: 'replay-model', agentCount: 3, conversation: true, sharedGround: true };

  /** Tick by tick; every 37th boundary words are said from outside and every held call is answered. */
  async function drive(exp: Experiment, double: HeldDouble, to: number): Promise<void> {
    while (exp.tick < to) {
      exp.advance(1);
      if (exp.tick % 37 === 0) {
        const at = positionOf(exp, exp.agentIds[0]!);
        exp.sayAt('Words from outside.', at.x, at.y);
        double.answerAll();
        await macrotask();
      }
    }
  }

  async function settle(exp: Experiment, double: HeldDouble): Promise<void> {
    for (let i = 0; i < 10 && exp.cognitionPending() > 0; i++) {
      double.answerAll();
      await macrotask();
    }
  }

  it('restores with zero live calls during the replay, verified identical; new thinks then go to the live backend', async () => {
    const double = new HeldDouble();
    const journal = new JournaledBackend(double.modelId, double);
    const exp = new Experiment({ ...options, mindBackend: journal, now: () => 0 });
    journal.attachClock(exp);
    const [a, b] = exp.agentIds as [number, number];
    exp.advance(10);
    exp.makeConscious(a);
    await drive(exp, double, 400);
    exp.makeConscious(b);
    await drive(exp, double, 1210);
    await settle(exp, double);
    expect(exp.cognitionPending()).toBe(0);
    const save = throughDisk(buildRunSave(exp, journal, 'engine-test'));
    // Not vacuous: replies, refusals and unreadable replies were all recorded.
    expect(save.thinks.filter((c) => c.reply !== undefined && c.reply.startsWith('{')).length).toBeGreaterThan(3);
    expect(save.thinks.some((c) => c.failure !== undefined)).toBe(true);
    expect(save.thinks.some((c) => c.reply === 'TEST DOUBLE: not a reply')).toBe(true);
    expect(save.thinks.some((c) => c.attempt === 1)).toBe(true);

    const live = new HeldDouble();
    const result = await replayRun(save, { live });
    expect(result.status === 'verified' ? [] : result.status === 'refused' ? result.problems : ['cancelled']).toEqual([]);
    if (result.status !== 'verified') return;
    expect(live.calls).toBe(0);
    expect(result.backend!.liveCalls).toBe(0);
    expect(fingerprintOf(result.exp)).toBe(fingerprintOf(exp));
    expect([...result.exp.conscious].sort()).toEqual([a, b].sort());

    // Both continue the same way; the restored run's thinks now reach `live`.
    await drive(exp, double, 1700);
    await drive(result.exp, live, 1700);
    expect(live.calls).toBeGreaterThan(0);
    expect(fingerprintOf(result.exp)).toBe(fingerprintOf(exp));
  });

  it('a tampered reply is refused', async () => {
    const double = new HeldDouble();
    const journal = new JournaledBackend(double.modelId, double);
    const exp = new Experiment({ ...options, mindBackend: journal, now: () => 0 });
    journal.attachClock(exp);
    exp.makeConscious(exp.agentIds[0]!);
    await drive(exp, double, 800);
    await settle(exp, double);
    const save = throughDisk(buildRunSave(exp, journal, 'engine-test'));
    const k = save.thinks.findIndex((c) => c.reply?.startsWith('{'));
    expect(k).toBeGreaterThanOrEqual(0);
    const thinks = save.thinks.map((c, i) => (i === k ? { ...c, reply: JSON.stringify({ goals: [], plan: [{ kind: 'Sleep' }], utterances: [] }) } : c));
    const live = new HeldDouble();
    const result = await replayRun({ ...save, thinks }, { live });    expect(result.status).toBe('refused');
    expect(live.calls).toBe(0);
  });
});
