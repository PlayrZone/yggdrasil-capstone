import type { Experiment } from '../runner/Experiment.js';
import type { PhysicalHost } from './PhysicalHost.js';

/** Run plane → host metres: `host = origin + scale * run`. */
export interface HostMapping {
  readonly originX: number;
  readonly originY: number;
  readonly scale: number;
}

/** One being as a host sees it, in HOST coordinates. */
export interface HostedBeing {
  readonly id: number;
  /** The body's own name — '' until a conscious being names itself. */
  readonly name: string;
  /** `run.nameOf(id)`: the name, or the run's placeholder for an unnamed being. */
  readonly label: string;
  readonly alive: boolean;
  readonly x: number;
  readonly y: number;
  /** `host.surfaceHeight(x, y)` — the being stands on the host's ground. */
  readonly z: number;
  /** Kind of the intent the body is executing, or null with no live plan. */
  readonly intent: string | null;
  readonly sleeping: boolean;
}

const IDENTITY: HostMapping = { originX: 0, originY: 0, scale: 1 };

/**
 * A run placed in a host's physical world. The host owns the clock: `step` is
 * the only way time moves. Everything else is a pure READ of the run — stepping
 * through a HostedRun leaves the run bit-identical to calling `advance`.
 *
 * This slice does not feed the host's ground back into the run: the run still
 * simulates on its own plane; the host only supplies height and the clock.
 */
export class HostedRun {
  readonly mapping: HostMapping;

  constructor(
    readonly run: Experiment,
    readonly host: PhysicalHost,
    mapping: Partial<HostMapping> = {},
  ) {
    this.mapping = { ...IDENTITY, ...mapping };
  }

  get tick(): number {
    return this.run.tick;
  }

  step(ticks: number): void {
    this.run.advance(ticks);
  }

  toHost(x: number, y: number): { x: number; y: number } {
    const m = this.mapping;
    return { x: m.originX + m.scale * x, y: m.originY + m.scale * y };
  }

  snapshot(): HostedBeing[] {
    const infos = [...this.run.agentInfos()].sort((a, b) => a.id - b.id);
    return infos.map((info) => {
      const p = this.toHost(info.x, info.y);
      const body = this.run.agentBody(info.id);
      const intent = body && !body.planDone ? (body.plan[body.planStep]?.kind ?? null) : null;
      return {
        id: info.id,
        name: info.name,
        label: this.run.nameOf(info.id),
        alive: info.alive,
        x: p.x,
        y: p.y,
        z: this.host.surfaceHeight(p.x, p.y),
        intent,
        sleeping: info.sleeping,
      };
    });
  }
}
