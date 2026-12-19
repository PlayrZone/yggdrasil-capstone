import { REPLY_MIN_GAP_TICKS } from '@yggdrasil/engine';
import type { ModelCallReport } from './sim/client.js';

/**
 * The words the UI uses for model-driven minds and the model-call counter,
 * kept apart from the components so they can be tested as plain functions.
 */

/** Run ticks per real second at 1× (one sim-day of 2400 ticks per 2 real hours, `sim/host.ts`). */
export const TICKS_PER_SECOND_AT_1X = 2400 / 7200;

/** "model calls: 12 of 2,000 used", or why the count cannot be shown. */
export function modelCallsLine(report: ModelCallReport): string {
  const s = report.status;
  if (!s) return 'model calls: count not available (the lab main process has not answered)';
  if (s.used === null) return `model calls: the counter cannot be read — every call is refused (${s.refusal ?? 'unreadable'})`;
  return `model calls: ${s.used.toLocaleString('en-US')} of ${s.limit.toLocaleString('en-US')} used`;
}

/** Why a new call would be refused now, in words, or null. */
export function callsRefusal(report: ModelCallReport): string | null {
  const s = report.status;
  if (!s) return null;
  if (s.used === null) return 'the model-call counter cannot be read, so every call is refused';
  if (s.used >= s.limit) return `all ${s.limit.toLocaleString('en-US')} model calls this lab allows have been made`;
  return null;
}

/** Whether the "mind" control may switch a being to a language model now, and if not, why not. */
export function modelControl(opts: { hasKey: boolean; runHasModel: boolean; calls: ModelCallReport }): { enabled: boolean; reason: string | null } {
  if (!opts.hasKey) return { enabled: false, reason: 'no API key is saved, so no language model can be called' };
  if (!opts.runHasModel) return { enabled: false, reason: 'this run was built without a language model — start a new world to use the key' };
  const refused = callsRefusal(opts.calls);
  if (refused) return { enabled: false, reason: refused };
  return { enabled: true, reason: null };
}

/**
 * What one model-driven being costs: one think per `thinkEvery` run ticks, at
 * the lab's current speed. Each think is one call, or two when the first reply
 * is refused or unreadable (the engine retries once). A being that hears words
 * from someone else may think again sooner, but not within
 * REPLY_MIN_GAP_TICKS of its last such reply.
 */
export function cadence(thinkEvery: number, speedMult: number): { ticks: number; perMinute: number; replyGap: number } {
  const ticksPerMinute = TICKS_PER_SECOND_AT_1X * speedMult * 60;
  return { ticks: thinkEvery, perMinute: thinkEvery > 0 ? ticksPerMinute / thinkEvery : 0, replyGap: REPLY_MIN_GAP_TICKS };
}

/** A calls-per-minute figure as the UI prints it. */
export function perMinuteText(n: number): string {
  if (n === 0) return '0';
  if (n < 0.1) return n.toFixed(3);
  if (n < 10) return n.toFixed(1);
  return Math.round(n).toLocaleString('en-US');
}

/** The run's refusal reasons for the mind switch, in words. */
export const MIND_REFUSALS: Record<string, string> = {
  'no-world': 'there is no world',
  'no-model-in-this-run': 'this run was built without a language model',
  'that-is-your-body': 'that is your body; you are its mind',
  'already-model-driven': 'it already thinks with the language model',
  'not-alive': 'it is not alive',
};
