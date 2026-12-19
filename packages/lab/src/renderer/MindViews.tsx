import React, { useEffect, useState } from 'react';
import { TICKS_PER_DAY } from '@yggdrasil/engine';
import type { ModelCallReport, SimClient } from './sim/client.js';
import type { AgentDetail } from './sim/protocol.js';
import { modelCallsLine } from './minds.js';

/** How many entries each of the three belief lists shows. */
const BELIEF_LIST_MAX = 12;

/** The model-call counter and the last failed call, kept current from main. */
export function useModelCalls(client: SimClient): ModelCallReport {
  const [report, setReport] = useState<ModelCallReport>(client.modelCalls);
  useEffect(() => client.onModelCalls(setReport), [client]);
  useEffect(() => {
    void client.refreshModelCalls();
  }, [client]);
  return report;
}

/**
 * "model calls: N of 2,000 used", and the last call that failed, with why. A
 * call the guard refused never reached the provider; the being acted on its
 * built-in policy instead.
 */
export function ModelCallsStatus({ report, nameOf }: { report: ModelCallReport; nameOf: (id: number) => string }): React.ReactElement {
  const f = report.lastFailure;
  return (
    <div className="modelcalls">
      <span>{modelCallsLine(report)}</span>
      {f && (
        <span className="vwarn">
          {' '}· last {f.refused ? 'refused' : 'failed'} call{f.beingId !== null ? ` (for ${nameOf(f.beingId)})` : ''}: {f.message}
          {f.refused ? ' — the provider was not called; ' : ' — '}
          the being acted on its built-in policy instead and tries again at its next think
        </span>
      )}
    </div>
  );
}

function dayOf(tick: number): number {
  return Math.floor(tick / TICKS_PER_DAY) + 1;
}

/**
 * What a being holds, in three lists that are never merged: what it learned
 * first-hand, what it took in from a structured telling (with who told it), and
 * the words it was told and still remembers, which it has not checked.
 */
export function BeliefLists({ detail, nameOf }: { detail: AgentDetail; nameOf: (id: number) => string }): React.ReactElement {
  const firstHand = detail.knowledge.filter((k) => k.origin !== 'testimony');
  return (
    <div className="beliefs">
      <label>Knows first-hand ({firstHand.length})</label>
      <ul>
        {firstHand.slice(0, BELIEF_LIST_MAX).map((k, i) => (
          <li key={i}>{k.statement} <em>{Math.round(k.confidence * 100)}%</em></li>
        ))}
        {firstHand.length === 0 && <li className="empty">nothing learned from its own experience yet</li>}
      </ul>
      <label>Holds from testimony — a rule another being passed on ({detail.testimony.length})</label>
      <ul>
        {detail.testimony.slice(0, BELIEF_LIST_MAX).map((k, i) => (
          <li key={i}>
            {k.statement} <em>{Math.round(k.confidence * 100)}% · {k.status === 'held' ? 'held' : 'not yet believed'}</em>
            {' '}<span className="t">from {k.from === null ? 'someone unknown' : nameOf(k.from)}</span>
          </li>
        ))}
        {detail.testimony.length === 0 && <li className="empty">no one has passed it a rule</li>}
      </ul>
      <label>Was told in words — unverified, never added to what it knows ({detail.told.length})</label>
      <ul>
        {detail.told.slice(0, BELIEF_LIST_MAX).map((t, i) => (
          <li key={i}>
            “{t.text}” <span className="t">— {t.fromOutside ? 'you, from outside the run' : t.byYourBody ? 'you (your body in the run)' : nameOf(t.speakerId)}, day {dayOf(t.tick)}, {t.addressedToYou ? 'said to it' : 'overheard'} ({t.speechAct})</span>
          </li>
        ))}
        {detail.told.length === 0 && <li className="empty">it remembers no words said to it or near it</li>}
      </ul>
    </div>
  );
}
