import React, { useEffect, useState } from 'react';
import { TICKS_PER_DAY } from '@yggdrasil/engine';
import type { DecisionRecord } from '@yggdrasil/engine';
import type { SimClient } from './sim/client.js';
import { MEMORY_PAGE, type InspectionWire, type MemoryWire } from './sim/protocol.js';

/** How often the panel asks the run again while it is open. */
const INSPECT_POLL_MS = 1000;
/** Earlier decisions listed under the latest one. */
const EARLIER_DECISIONS_SHOWN = 8;

function dayOf(tick: number): number {
  return Math.floor(tick / TICKS_PER_DAY) + 1;
}

function num(v: unknown): string {
  return typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : String(v);
}

/** One plan step as the run holds it: the act and every argument it carries, nothing added. */
export function stepText(step: Record<string, unknown>, nameOf: (id: number) => string): string {
  const parts: string[] = [String(step['kind'])];
  for (const [key, value] of Object.entries(step)) {
    if (key === 'kind' || value === undefined) continue;
    if (key === 'utterance' && value && typeof value === 'object') {
      const u = value as { speechAct?: string; targetId?: number | null; text?: string | null };
      parts.push(`${u.text ? `“${u.text}”` : '(no words)'} (${u.speechAct ?? '?'})${typeof u.targetId === 'number' ? ` to ${nameOf(u.targetId)}` : ''}`);
    } else if (key === 'targetId' && typeof value === 'number') {
      parts.push(`target #${value}`);
    } else {
      parts.push(`${key} ${num(value)}`);
    }
  }
  return parts.join(' · ');
}

/** A plan as comparable text: each step's arguments in key order, an utterance by its words only. */
function planKey(steps: readonly Record<string, unknown>[]): string {
  return steps
    .map((s) =>
      Object.keys(s)
        .sort()
        .map((k) => `${k}=${k === 'utterance' ? String((s[k] as { text?: unknown } | undefined)?.text) : String(s[k])}`)
        .join(','),
    )
    .join('|');
}

function needsText(needs: Record<string, number>): string {
  const entries = Object.entries(needs);
  return entries.length ? entries.map(([k, v]) => `${k} ${num(v)}`).join(', ') : 'not recorded (no body)';
}

/** Who decided, in words, from the record alone. */
function deciderText(r: DecisionRecord): string {
  switch (r.decider) {
    case 'policy':
      return `the built-in policy (trigger: ${r.trigger})`;
    case 'model':
      return `the language model (asked at tick ${r.model?.askedAtTick ?? '?'}, reply landed at tick ${r.tick}; trigger: ${r.trigger})`;
    case 'policy-after-model-failure':
      return `the built-in policy, because the language model's reply was not used (asked at tick ${r.model?.askedAtTick ?? '?'}; trigger: ${r.trigger})`;
    case 'person':
      return 'your command';
  }
}

function LatestDecision({ r, nameOf }: { r: DecisionRecord; nameOf: (id: number) => string }): React.ReactElement {
  return (
    <ul>
      <li>tick {r.tick} (day {dayOf(r.tick)}) — decided by <b>{deciderText(r)}</b></li>
      {r.decider === 'policy' && (
        <li>{r.policyBranch !== null
          ? <>branch of the policy that chose it: <b>{r.policyBranch}</b></>
          : <>the policy does not record why; shown is what it records: the trigger, the needs and the goals</>}</li>
      )}
      {r.decider === 'model' && (
        <li>its thought: {r.model?.thought ? <>“{r.model.thought}”</> : <i>it wrote none</i>}
          {r.model && r.model.utterances.length > 0 && (
            <> · its words: {r.model.utterances.map((u) => `“${u.text ?? ''}” (${u.speechAct}${u.targetId !== null ? ` to ${nameOf(u.targetId)}` : ''})`).join('; ')}</>
          )}
        </li>
      )}
      {r.decider === 'policy-after-model-failure' && (
        <li>why the reply was not used (the engine&apos;s record): {r.model?.failure} · the built-in policy&apos;s branch is not recorded for this case</li>
      )}
      <li>needs at that moment (0 satisfied, 100 desperate): {needsText(r.needs)}</li>
      {r.decider !== 'person' && (
        <li>goals it held after deciding: {r.goals.length ? r.goals.map((g) => g.description).join('; ') : <i>none</i>}</li>
      )}
      <li>plan handed to the body: {r.plan.length ? r.plan.map((s) => stepText(s, nameOf)).join(' → ') : <i>empty</i>}</li>
    </ul>
  );
}

function originText(m: MemoryWire, nameOf: (id: number) => string): string {
  const base = m.origin === 'experience' ? 'own experience' : m.origin === 'observation' ? 'saw it' : m.origin === 'testimony' ? 'was told' : m.origin;
  if (m.toldBy === null) return base;
  const who = m.toldBy === -1 ? 'you, from outside the run' : m.toldBy === 0 ? 'an idea given from outside the run' : m.byYourBody ? 'you (your body)' : nameOf(m.toldBy);
  return `${base} · words from ${who}`;
}

/**
 * Goals, plan, "why this plan", decisions, interactions and memories for one
 * body, asked of the run every `INSPECT_POLL_MS` while shown. Everything is
 * the run's own record; where the run records nothing, the panel says so.
 */
export function InspectionPanel({ client, id, nameOf }: { client: SimClient; id: number; nameOf: (id: number) => string }): React.ReactElement {
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<InspectionWire | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    setOffset(0);
    setData(null);
  }, [id]);

  useEffect(() => {
    let live = true;
    const read = (): void => {
      client.query({ name: 'inspect', id, memoryOffset: offset }).then(
        (d) => {
          if (!live) return;
          setData(d);
          setFailed(null);
        },
        (e: unknown) => {
          if (live) setFailed(e instanceof Error ? e.message : String(e));
        },
      );
    };
    read();
    const timer = setInterval(read, INSPECT_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, id, offset]);

  if (failed) return <p className="vnote">the run did not answer: {failed}</p>;
  if (!data || data.id !== id) return <p className="vnote">asking the run…</p>;
  const latest = data.decisions.recent[0];
  const holdsOther = latest !== undefined && planKey(latest.plan) !== planKey(data.plan.steps);
  const mem = data.memories;
  const ix = data.interactions;
  return (
    <div className="inspect">
      <p className="vnote">read from the run every {INSPECT_POLL_MS / 1000} s · tick {data.tick} (day {dayOf(data.tick)})</p>
      {data.person && (
        <p className="vnote">Your body has no mind: it has no goals and no memories. Its decisions are your accepted commands.</p>
      )}

      {data.goals !== null && (
        <>
          <label>Current goals (as its mind holds them)</label>
          <ul>
            {data.goals.length
              ? data.goals.map((g) => <li key={g.id}>{g.description}{g.need ? ` (serves ${g.need})` : ''}</li>)
              : <li className="empty">none — its last decision set no goals</li>}
          </ul>
        </>
      )}

      <label>Current plan ({data.plan.done ? 'done' : `on step ${data.plan.step + 1} of ${data.plan.steps.length}`})</label>
      <ul>
        {data.plan.steps.map((s, i) => (
          <li key={i} className={i === data.plan.step ? 'now' : undefined}>{i === data.plan.step ? '▶ ' : ''}{stepText(s, nameOf)}</li>
        ))}
        {data.plan.steps.length === 0 && <li className="empty">no plan</li>}
        {data.plan.done && <li className="empty">the plan is done{data.person ? '' : '; it plans again on its next tick'}</li>}
      </ul>

      <label>Why this plan — its latest decision, as recorded</label>
      {latest ? <LatestDecision r={latest} nameOf={nameOf} /> : <ul><li className="empty">no decision recorded for it yet</li></ul>}
      {holdsOther && (
        <p className="vnote">
          The plan its body holds now is not the plan handed at that decision. The one rule in the run that changes a held plan is the
          body&apos;s own: at critical hunger, carrying nourishing food, it puts an Eat step in front of the current step.
        </p>
      )}

      <label>Decisions ({data.decisions.total} in all; the latest {data.decisions.recent.length} kept)</label>
      <ul>
        {data.decisions.recent.slice(1, 1 + EARLIER_DECISIONS_SHOWN).map((r, i) => (
          <li key={i}>
            tick {r.tick} · {r.decider === 'policy' ? r.policyBranch ?? 'built-in policy (no reason recorded)' : r.decider === 'person' ? 'your command' : r.decider === 'model' ? 'language model' : 'built-in policy (model reply not used)'}
            {' '}· {r.plan.map((s) => String(s['kind'])).join(' → ') || 'empty plan'}
          </li>
        ))}
        {data.decisions.recent.length <= 1 && <li className="empty">no earlier decision kept</li>}
      </ul>

      <label>Physical interactions (whole run)</label>
      <ul>
        {ix.counts.map((c) => <li key={c.act}>{c.act}: {c.ok} succeeded · {c.failed} failed</li>)}
        {ix.counts.length === 0 && <li className="empty">no physical act or refusal recorded for it</li>}
      </ul>
      <ul>
        {ix.recent.map((e, i) => (
          <li key={i}>
            day {e.day} · tick {e.tick} · {e.act}{e.what ? ` ${e.what}` : ''}{e.targetId !== null ? ` (#${e.targetId})` : ''} at ({num(e.x)}, {num(e.y)}) ·{' '}
            {e.ok ? 'done' : <b>failed: {e.reason ?? e.event}</b>}
          </li>
        ))}
      </ul>
      {ix.recordDropped > 0 && (
        <p className="vwarn">The run&apos;s interaction record is full ({ix.recordCap} entries): {ix.recordDropped} older entries were dropped; the counts above still include them.</p>
      )}

      {mem !== null && (
        <>
          <label>Memories (its own stream, newest first) — holds {mem.held} of {mem.formed} ever formed</label>
          <ul>
            {mem.page.map((m) => (
              <li key={m.id}>
                day {dayOf(m.tick)} · {m.type} · {originText(m, nameOf)}{m.objectKind ? ` · ${m.objectKind}` : ''}
                {m.words ? <> · “{m.words}”</> : null} · salience {m.importance.toFixed(2)}
              </li>
            ))}
            {mem.page.length === 0 && <li className="empty">{data.alive ? 'no memories held' : 'none held: the engine releases a mind\u2019s memories at death'}</li>}
          </ul>
          <p className="vnote">
            {mem.held > 0 && <>showing {mem.offset + 1}–{mem.offset + mem.page.length} of {mem.held} held. </>}
            The engine keeps at most {mem.capacity} memories per mind; older, less important ones are dropped as new ones form.{' '}
            <button disabled={mem.offset === 0} onClick={() => setOffset(Math.max(0, mem.offset - MEMORY_PAGE))}>Newer</button>{' '}
            <button disabled={mem.offset + MEMORY_PAGE >= mem.held} onClick={() => setOffset(mem.offset + MEMORY_PAGE)}>Older</button>
          </p>
        </>
      )}
    </div>
  );
}
