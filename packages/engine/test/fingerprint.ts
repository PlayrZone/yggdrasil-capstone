import { Experiment } from '../src/runner/Experiment.js';
import { fingerprintOf } from '../src/runner/fingerprint.js';
import type { ScenarioId } from '../src/worlds/forager/scale.js';

/**
 * The run fingerprint lives in `src/runner/fingerprint.ts` (moved there
 * unchanged so a host can prove a restored run identical); every test and the
 * baseline keep importing it from here.
 */
export { fingerprintOf };

/** Ticks at which every golden run is fingerprinted. */
export const GOLDEN_CHECKPOINTS = [1200, 3000] as const;

export interface GoldenRun {
  readonly name: string;
  readonly seed: string;
  readonly agents: number;
  /** Absent = the classic world, which is what every original golden used. */
  readonly scenario?: ScenarioId;
  /** Ticks to fingerprint at, when this run is not on the standard pair. */
  readonly checkpoints?: readonly number[];
  /** Metres a tile stays live. Left out = the scenario's own default. */
  readonly activityRadius?: number;
  /** Pre-run seeding, so the culture + craft-observation paths are locked too. */
  readonly setup?: (exp: Experiment) => void;
  readonly craftLearning?: boolean;
}

/** Run one config at an explicit activation radius — the radius-independence proof. */
export function fingerprintsAtRadius(run: GoldenRun, activityRadius: number): string[] {
  return fingerprintsFor({ ...run, activityRadius });
}

/** Three seeds × two population sizes, plus one seeded-culture/craft world. */
export const GOLDEN_RUNS: readonly GoldenRun[] = [
  { name: 'alpha-20', seed: 'golden-alpha', agents: 20 },
  { name: 'alpha-70', seed: 'golden-alpha', agents: 70 },
  { name: 'beta-20', seed: 'golden-beta', agents: 20 },
  { name: 'beta-70', seed: 'golden-beta', agents: 70 },
  { name: 'gamma-20', seed: 'golden-gamma', agents: 20 },
  { name: 'gamma-70', seed: 'golden-gamma', agents: 70 },
  {
    name: 'seeded-30',
    seed: 'golden-seeded',
    agents: 30,
    craftLearning: true,
    setup: (exp) => {
      exp.seedMyth('The first makers raised a home by the great river', { timesHeard: 5 });
      exp.seedRecipe('spear', exp.agentIds.slice(0, 2));
    },
  },
];

/** Run one config to each checkpoint, fingerprinting the whole state at each. */
export function fingerprintsFor(run: GoldenRun): string[] {
  const exp = new Experiment({
    seed: run.seed,
    agentCount: run.agents,
    ...(run.craftLearning ? { craftLearning: true } : {}),
    ...(run.scenario ? { scenario: run.scenario } : {}),
    ...(run.activityRadius !== undefined ? { activityRadius: run.activityRadius } : {}),
  });
  run.setup?.(exp);
  const out: string[] = [];
  let at = 0;
  for (const cp of run.checkpoints ?? GOLDEN_CHECKPOINTS) {
    exp.advance(cp - at);
    at = cp;
    out.push(fingerprintOf(exp));
  }
  return out;
}

/**
 * THE CONTINENT'S OWN GOLDENS. Two configs, deliberately unlike each other:
 * a small band that stays in the valley, and a larger one seeded with a myth
 * so the culture and pilgrimage paths are locked in the bigger world too.
 */
export const CONTINENT_RUNS: readonly GoldenRun[] = [
  { name: 'continent-40', seed: 'golden-continent', agents: 40, scenario: 'forager-continent' },
  {
    name: 'continent-120-seeded',
    seed: 'golden-continent-b',
    agents: 120,
    scenario: 'forager-continent',
    craftLearning: true,
    setup: (exp) => {
      exp.seedMyth('The first makers raised a home by the great river', { timesHeard: 5 });
      exp.seedRecipe('spear', exp.agentIds.slice(0, 2));
    },
  },
];
