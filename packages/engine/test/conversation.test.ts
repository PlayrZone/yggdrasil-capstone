import { describe, expect, it, vi } from 'vitest';
import {
  AgentMind,
  CONVERSATION_LINES_MAX,
  Experiment,
  REPLY_MIN_GAP_TICKS,
  SAID_TO_ALL_MAX,
  TICKS_PER_DAY,
  foragerAdapter,
} from '../src/index.js';
import type { ExperimentOptions, IMindBackend, KnowledgeRule, ThinkInput, ThinkPrompt, ThinkTrigger, Utterance } from '../src/index.js';
import { fingerprintOf } from './fingerprint.js';
import { mem, resetIds } from './helpers.js';

/**
 * CONVERSATION (Milestone 6, "genuine communication", the engine half).
 *
 * Every "mind" below is a TEST DOUBLE defined in this file: a script with fixed
 * words, not a language model. Nothing it says is evidence about Yggdrasil; it
 * only proves that words travel, set off a think, are remembered, and stay
 * beliefs-not-knowledge. A double answers only from what its input carries.
 */

// The runs below advance one tick at a time and let every think land in between.
vi.setConfig({ testTimeout: 120_000 });

interface Call {
  id: number;
  tick: number;
  trigger: ThinkTrigger;
  user: string;
  input: ThinkInput;
}

type Script = (me: number, input: ThinkInput, calls: readonly Call[]) => Utterance[];

/** TEST DOUBLE: keeps every prompt it is handed and answers with the words its script returns. */
class ScriptedDouble implements IMindBackend {
  readonly modelId = 'test/scripted-conversation';
  readonly calls: Call[] = [];
  readonly inflight = new Map<number, number>();
  maxInflight = 0;

  constructor(
    private readonly script: Script,
    private readonly delayMs = 0,
  ) {}

  async complete(prompt: ThinkPrompt, input: ThinkInput): Promise<string> {
    const me = input.snapshot.id;
    const now = (this.inflight.get(me) ?? 0) + 1;
    this.inflight.set(me, now);
    this.maxInflight = Math.max(this.maxInflight, now);
    this.calls.push({ id: me, tick: input.worldView.tick, trigger: input.trigger, user: prompt.user, input });
    const utterances = this.script(me, input, this.calls);
    if (this.delayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, this.delayMs));
    this.inflight.set(me, (this.inflight.get(me) ?? 1) - 1);
    return JSON.stringify({ goals: [], plan: [], utterances });
  }
}

const CALM = { hunger: 0, rest: 0, safety: 0, socialConnection: 0, health: 100, clearSickness: true } as const;

function world(seed: string, beings: number, backend: IMindBackend, extra: Partial<ExperimentOptions> = {}): Experiment {
  return new Experiment({ seed, agentCount: beings, mindBackend: backend, now: () => 0, conversation: true, ...extra });
}

/** Advance one tick at a time, holding everyone calm and where `place` puts them, letting thinks land in between. */
async function run(exp: Experiment, ticks: number, place: () => void): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    exp.provisionNeeds(exp.agentIds, CALM);
    place();
    exp.advance(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** A dry point near the world's origin with dry ground `room` around it (a person cannot enter deep water). */
function dryPoint(exp: Experiment, room = 12): { x: number; y: number } {
  const g = exp.geography;
  for (let r = 0; r < g.span / 2; r += 5) {
    for (let k = 0; k < 16; k++) {
      const x = g.origin.x + r * Math.cos((k / 16) * Math.PI * 2);
      const y = g.origin.y + r * Math.sin((k / 16) * Math.PI * 2);
      let dry = true;
      for (let dx = -room; dx <= room && dry; dx += 2) {
        for (let dy = -room; dy <= room && dry; dy += 2) if (g.isDeepWater(x + dx, y + dy)) dry = false;
      }
      if (dry) return { x, y };
    }
  }
  throw new Error('no dry point');
}

/** Ticks at which `id` said `text` (its UtteranceSpoken events). */
function spokenAt(exp: Experiment, log: { tick: number; actor: number; text: string }[], id: number, text: string): number[] {
  void exp;
  return log.filter((e) => e.actor === id && e.text === text).map((e) => e.tick);
}

function listenSpeech(exp: Experiment): { tick: number; actor: number; text: string }[] {
  const log: { tick: number; actor: number; text: string }[] = [];
  exp.bus.on((e) => {
    if (e.type !== 'UtteranceSpoken') return;
    const u = e.payload['utterance'] as Utterance | undefined;
    if (typeof u?.text === 'string') log.push({ tick: e.tick, actor: e.actorId, text: u.text });
  });
  return log;
}

describe('(a) two model-driven beings: hearing sets off the reply', () => {
  it('B thinks because it heard A (not on its interval), its prompt carries the words, and A hears the answer', async () => {
    const QUESTION = 'Where is the water?';
    const ANSWER = 'East, past the stones.';
    let a = 0;
    let b = 0;
    const double = new ScriptedDouble((me, input, calls) => {
      if (me === a && !calls.slice(0, -1).some((c) => c.id === a)) return [{ targetId: b, speechAct: 'request', text: QUESTION }];
      const heardQuestion = (input.heard ?? []).some((h) => h.speakerId === a && h.text === QUESTION);
      const answeredBefore = calls.slice(0, -1).some((c) => c.id === b && (c.input.heard ?? []).some((h) => h.text === QUESTION));
      if (me === b && heardQuestion && !answeredBefore) return [{ targetId: a, speechAct: 'inform', text: ANSWER }];
      return [];
    });
    const exp = world('conversation-a', 2, double);
    [a, b] = exp.agentIds as [number, number];
    exp.makeConscious(a);
    exp.makeConscious(b);
    const speech = listenSpeech(exp);
    const o = exp.geography.origin;
    await run(exp, 400, () => {
      exp.relocate(a, o.x, o.y);
      exp.relocate(b, o.x + 4, o.y);
    });
    await exp.settleCognition();

    const asked = spokenAt(exp, speech, a, QUESTION);
    expect(asked).toHaveLength(1);
    const bHeard = double.calls.find((c) => c.id === b && (c.input.heard ?? []).some((h) => h.text === QUESTION))!;
    expect(bHeard).toBeDefined();
    expect(bHeard.trigger).toBe('conversation');
    expect(exp.minds.get(b)!.shouldThink(bHeard.tick)).toBe(false);
    // It thought at the tick the words were heard, not at its next interval.
    expect(bHeard.tick).toBe(asked[0]);
    expect(bHeard.user).toContain('Why you are thinking now: conversation.');
    expect(bHeard.user).toContain(`agent #${a}, to you (request): ${JSON.stringify(QUESTION)}`);

    const answered = spokenAt(exp, speech, b, ANSWER);
    expect(answered).toHaveLength(1);
    const aHeard = double.calls.find((c) => c.id === a && (c.input.heard ?? []).some((h) => h.text === ANSWER))!;
    expect(aHeard).toBeDefined();
    expect(aHeard.trigger).toBe('conversation');
    expect(aHeard.tick).toBe(answered[0]);
    expect(aHeard.user).toContain(`agent #${b}, to you (inform): ${JSON.stringify(ANSWER)}`);
  });

  it('two beings that always answer cannot reply faster than REPLY_MIN_GAP_TICKS, and never have two calls pending', async () => {
    let a = 0;
    let b = 0;
    let n = 0;
    const double = new ScriptedDouble((me) => [{ targetId: me === a ? b : a, speechAct: 'inform', text: `line ${++n}` }], 3);
    const exp = world('conversation-pingpong', 2, double);
    [a, b] = exp.agentIds as [number, number];
    exp.makeConscious(a);
    exp.makeConscious(b);
    const o = exp.geography.origin;
    await run(exp, 600, () => {
      exp.relocate(a, o.x, o.y);
      exp.relocate(b, o.x + 4, o.y);
    });
    await exp.settleCognition();

    for (const id of [a, b]) {
      const replies = double.calls.filter((c) => c.id === id && c.trigger === 'conversation').map((c) => c.tick);
      expect(replies.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < replies.length; i++) expect(replies[i]! - replies[i - 1]!).toBeGreaterThanOrEqual(REPLY_MIN_GAP_TICKS);
    }
    expect(double.maxInflight).toBe(1);
  });
});

describe('(b) the person speaks: addressed, overheard, out of earshot', () => {
  it('reaches the addressee flagged as said to it, a bystander as overheard, and no one beyond earshot', async () => {
    const WORDS = 'The berries by the river are safe.';
    const double = new ScriptedDouble(() => []);
    const exp = world('conversation-person', 3, double);
    const [addressee, bystander, far] = exp.agentIds as [number, number, number];
    for (const id of exp.agentIds) exp.makeConscious(id);
    const o = dryPoint(exp);
    const person = exp.embodyPerson({ x: o.x, y: o.y })!;
    expect(person).not.toBeNull();
    const farX = o.x + 400 < exp.geography.span - exp.geography.edge ? o.x + 400 : o.x - 400;
    const place = (): void => {
      exp.relocate(person, o.x, o.y);
      exp.relocate(addressee, o.x + 3, o.y);
      exp.relocate(bystander, o.x, o.y + 5);
      exp.relocate(far, farX, o.y);
      exp.provisionNeeds([person], CALM);
    };
    expect(exp.perception.radius(exp.tick)).toBeLessThan(400);
    await run(exp, 20, place);
    const before = double.calls.length;
    expect(exp.commandPerson(person, { kind: 'Speak', text: WORDS, targetId: addressee })).toEqual({ accepted: true });
    await run(exp, 20, place);
    await exp.settleCognition();

    const after = double.calls.slice(before);
    const firstWith = (id: number): Call | undefined => after.find((c) => c.id === id && c.user.includes(WORDS));
    const toAddressee = firstWith(addressee)!;
    expect(toAddressee.trigger).toBe('conversation');
    expect(toAddressee.user).toContain(`agent #${person}, to you (inform): ${JSON.stringify(WORDS)}`);
    expect(toAddressee.user).toContain(`they, to you (inform): ${JSON.stringify(WORDS)}`);
    const toBystander = firstWith(bystander)!;
    expect(toBystander.trigger).toBe('conversation');
    expect(toBystander.user).toContain(`agent #${person} (inform): ${JSON.stringify(WORDS)}`);
    expect(toBystander.user).not.toContain(`agent #${person}, to you`);
    expect(toBystander.user).toContain(`they, to agent #${addressee} (inform): ${JSON.stringify(WORDS)}`);
    expect(double.calls.some((c) => c.id === far && c.user.includes(WORDS))).toBe(false);
    expect(exp.minds.get(far)!.told()).toEqual([]);
  });
});

describe('(c) a conversation is remembered when the two meet again', () => {
  it('after 3,000 ticks apart, both prompts carry the earlier exchange with its day', async () => {
    const ASK = 'Meet me at the big rock.';
    const REPLY = 'I will come at dusk.';
    let a = 0;
    let b = 0;
    const double = new ScriptedDouble((me, input, calls) => {
      const earlier = calls.slice(0, -1);
      if (me === a && !earlier.some((c) => c.id === a)) return [{ targetId: b, speechAct: 'request', text: ASK }];
      if (me === b && (input.heard ?? []).some((h) => h.text === ASK) && !earlier.some((c) => c.id === b && (c.input.heard ?? []).some((h) => h.text === ASK))) {
        return [{ targetId: a, speechAct: 'inform', text: REPLY }];
      }
      return [];
    });
    const exp = world('conversation-memory', 2, double);
    [a, b] = exp.agentIds as [number, number];
    exp.makeConscious(a);
    exp.makeConscious(b);
    const speech = listenSpeech(exp);
    const o = exp.geography.origin;
    const together = (): void => {
      exp.relocate(a, o.x, o.y);
      exp.relocate(b, o.x + 4, o.y);
    };
    const apart = (): void => {
      exp.relocate(a, o.x, o.y);
      exp.relocate(b, o.x + 400, o.y);
    };
    await run(exp, 300, together);
    const askedAt = spokenAt(exp, speech, a, ASK)[0]!;
    const repliedAt = spokenAt(exp, speech, b, REPLY)[0]!;
    expect(askedAt).toBeDefined();
    expect(repliedAt).toBeDefined();
    const apartFrom = exp.tick;
    await run(exp, 3000, apart);
    const metAgain = exp.tick;
    expect(metAgain - apartFrom).toBe(3000);

    // While apart: nobody is perceived, so no conversation section; once the words are older
    // than the heard window, what A said still reaches B as a thing it was told and has not checked.
    const lateApart = double.calls.filter((c) => c.id === b && c.tick > askedAt + 1200 && c.tick < metAgain);
    expect(lateApart.length).toBeGreaterThan(0);
    for (const c of lateApart) {
      expect(c.user).not.toContain('CONVERSATIONS WITH THOSE AROUND YOU NOW');
      expect(c.user).not.toContain('WORDS YOU HEARD');
      expect(c.user).toContain('OTHER THINGS YOU WERE TOLD');
      expect(c.user).toContain(`agent #${a}, to you (request): ${JSON.stringify(ASK)}`);
    }

    await run(exp, 200, together);
    await exp.settleCognition();
    const day = (tick: number): number => Math.floor(tick / TICKS_PER_DAY) + 1;
    const bAgain = double.calls.find((c) => c.id === b && c.tick >= metAgain)!;
    const aAgain = double.calls.find((c) => c.id === a && c.tick >= metAgain)!;
    expect(bAgain).toBeDefined();
    expect(aAgain).toBeDefined();
    expect(bAgain.user).toContain('CONVERSATIONS WITH THOSE AROUND YOU NOW');
    expect(bAgain.user).toContain(`  with agent #${a}:\n    - day ${day(askedAt)}, they, to you (request): ${JSON.stringify(ASK)}\n    - day ${day(repliedAt)}, you, to them (inform): ${JSON.stringify(REPLY)}`);
    expect(aAgain.user).toContain(`  with agent #${b}:\n    - day ${day(askedAt)}, you, to them (request): ${JSON.stringify(ASK)}\n    - day ${day(repliedAt)}, they, to you (inform): ${JSON.stringify(REPLY)}`);
    // Shown in the conversation, so not repeated among the other told things.
    expect(bAgain.user).not.toContain('OTHER THINGS YOU WERE TOLD');
  });

  it('keeps only the newest CONVERSATION_LINES_MAX lines with one being', () => {
    resetIds();
    const mind = new AgentMind(2, foragerAdapter);
    for (let i = 0; i < CONVERSATION_LINES_MAX + 3; i++) {
      mind.observe(heardRecord(100 + i, 7, { speechAct: 'inform', text: `n${i}`, targetId: 2 }));
    }
    const view = { tick: 5000, night: false, season: 'spring', agents: [{ id: 7, place: undefined as never }], resources: [], structures: [] };
    const talk = mind.talkContext(view);
    expect(talk.conversations).toHaveLength(1);
    expect(talk.conversations![0]!.lines.map((l) => l.text)).toEqual(
      Array.from({ length: CONVERSATION_LINES_MAX }, (_, k) => `n${k + 3}`),
    );
    // The three that fell out of the conversation are still told things.
    expect(talk.toldUnchecked?.map((h) => h.text)).toEqual(['n2', 'n1', 'n0']);
  });
});

/** A heard memory as the event pipeline forms it for whoever was addressed. */
function heardRecord(tick: number, speaker: number, utterance: Utterance) {
  const { id: _id, ...record } = mem(tick, 'UtteranceSpoken', { subjects: [speaker], toldBy: speaker, utterance });
  return record;
}

describe('(d) told(): words are remembered as unchecked claims, never knowledge', () => {
  it('lists a free-text claim with its speaker and leaves the knowledge store unchanged', () => {
    resetIds();
    const mind = new AgentMind(2, foragerAdapter);
    const knowledgeBefore = JSON.stringify(mind.knowledge.all());
    mind.observe(heardRecord(300, 9, { speechAct: 'inform', text: 'Red mushrooms make you strong.', targetId: 2 }));
    mind.consolidate(400);
    expect(mind.told()).toEqual([
      { tick: 300, speakerId: 9, fromOutside: false, text: 'Red mushrooms make you strong.', speechAct: 'inform', addressedToYou: true },
    ]);
    expect(JSON.stringify(mind.knowledge.all())).toBe(knowledgeBefore);
  });

  it('a structured share-knowledge still goes through testimony intake, with who told it', () => {
    resetIds();
    const mind = new AgentMind(1, foragerAdapter);
    const rule: KnowledgeRule = { kind: 'context-association', event: 'GatherSucceeded', objectKind: 'berry', feature: 'nearWater', direction: 'positive' };
    mind.observe(heardRecord(10, 4, { targetId: 1, speechAct: 'share-knowledge', rule, ruleConfidence: 0.9, text: 'Berries grow near water.' }));
    const all = mind.knowledge.all();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ origin: 'testimony', testimonyFrom: 4 });
    expect(mind.told().map((h) => [h.speakerId, h.speechAct, h.text])).toEqual([[4, 'share-knowledge', 'Berries grow near water.']]);
  });

  it('the inspector shows the three apart: first-hand, structured testimony with its teller, words told', () => {
    const exp = new Experiment({ seed: 'conversation-detail', agentCount: 2 });
    const [a, b] = exp.agentIds as [number, number];
    const o = exp.geography.origin;
    exp.relocate(a, o.x, o.y);
    exp.relocate(b, o.x + 4, o.y);
    const rule: KnowledgeRule = { kind: 'context-association', event: 'GatherSucceeded', objectKind: 'berry', feature: 'nearWater', direction: 'positive' };
    exp.authorEvent({ tick: exp.tick, type: 'UtteranceSpoken', actorId: a, targetIds: [b], x: o.x, y: o.y, payload: { utterance: { targetId: b, speechAct: 'share-knowledge', rule, ruleConfidence: 0.9, text: 'Berries grow near water.' } } });
    exp.authorEvent({ tick: exp.tick, type: 'UtteranceSpoken', actorId: a, targetIds: [], x: o.x, y: o.y, payload: { utterance: { speechAct: 'inform', text: 'The wolves sleep by day.' } } });
    const detail = exp.agentDetail(b)!;
    expect(detail.testimony).toEqual([expect.objectContaining({ from: a })]);
    expect(detail.told.map((t) => [t.speakerId, t.text, t.addressedToYou])).toEqual([
      [a, 'The wolves sleep by day.', false],
      [a, 'Berries grow near water.', true],
    ]);
    expect(detail.knowledge.every((k) => typeof k.origin === 'string')).toBe(true);
  });
});

describe('(f) a being is shown its own words said to no one in particular', () => {
  it('words said with no target come back in its next prompt under their own section, and nowhere else', async () => {
    const WORDS = 'Anyone hungry? The bush by the rock is full.';
    let a = 0;
    const double = new ScriptedDouble((me, _input, calls) =>
      me === a && !calls.slice(0, -1).some((c) => c.id === a) ? [{ speechAct: 'inform', text: WORDS }] : []);
    const exp = world('conversation-said-to-all', 2, double);
    const [first, b] = exp.agentIds as [number, number];
    a = first;
    exp.makeConscious(a);
    exp.makeConscious(b);
    const speech = listenSpeech(exp);
    const o = exp.geography.origin;
    const knowledgeBefore = JSON.stringify(exp.minds.get(a)!.knowledge.all());
    await run(exp, 400, () => {
      exp.relocate(a, o.x, o.y);
      exp.relocate(b, o.x + 4, o.y);
    });
    await exp.settleCognition();

    const saidAt = spokenAt(exp, speech, a, WORDS);
    expect(saidAt).toHaveLength(1);
    const before = double.calls.filter((c) => c.id === a && c.tick <= saidAt[0]!);
    for (const c of before) expect(c.user).not.toContain('WHAT YOU SAID TO EVERYONE NEAR');
    const next = double.calls.find((c) => c.id === a && c.tick > saidAt[0]!)!;
    expect(next).toBeDefined();
    const day = Math.floor(saidAt[0]! / TICKS_PER_DAY) + 1;
    expect(next.user).toContain(`WHAT YOU SAID TO EVERYONE NEAR (newest first):\n  - day ${day} (inform): ${JSON.stringify(WORDS)}`);
    expect(next.input.saidToAll).toEqual([{ tick: saidAt[0], speechAct: 'inform', text: WORDS }]);
    expect(JSON.stringify(next.input.conversations ?? [])).not.toContain(WORDS);
    expect(exp.minds.get(a)!.told().some((t) => t.text === WORDS)).toBe(false);
    expect(JSON.stringify(exp.minds.get(a)!.knowledge.all())).toBe(knowledgeBefore);
    // The hearer gets the words as heard speech, not as its own.
    const bNext = double.calls.find((c) => c.id === b && c.tick >= saidAt[0]!)!;
    expect(bNext.input.saidToAll).toBeUndefined();
    expect(bNext.user).toContain(JSON.stringify(WORDS));
  });

  it('keeps only the newest SAID_TO_ALL_MAX, newest first', () => {
    resetIds();
    const mind = new AgentMind(2, foragerAdapter);
    for (let i = 0; i < SAID_TO_ALL_MAX + 2; i++) {
      const { id: _id, ...own } = mem(100 + i, 'UtteranceSpoken', { subjects: [], utterance: { speechAct: 'inform', text: `s${i}` } });
      mind.observe(own);
    }
    const talk = mind.talkContext({ tick: 5000, night: false, season: 'spring', agents: [], resources: [], structures: [] } as never);
    expect(talk.saidToAll?.map((s) => s.text)).toEqual(Array.from({ length: SAID_TO_ALL_MAX }, (_, k) => `s${SAID_TO_ALL_MAX + 1 - k}`));
    expect(talk.toldUnchecked).toBeUndefined();
    expect(mind.told()).toEqual([]);
  });
});

describe('(e) runs with no conscious being are untouched by the option', () => {
  it('a reflex run gives the same fingerprint with `conversation` on and off', () => {
    const off = new Experiment({ seed: 'conversation-reflex', agentCount: 12 });
    const on = new Experiment({ seed: 'conversation-reflex', agentCount: 12, conversation: true });
    off.advance(1500);
    on.advance(1500);
    expect(fingerprintOf(on)).toBe(fingerprintOf(off));
  });
});
