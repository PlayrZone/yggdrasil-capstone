import { World } from '../core/World.js';
import type { Entity } from '../core/Entity.js';
import type { GahallianBody } from '../body/GahallianBody.js';
import type { Intent as BodyIntent } from '../body/contract.js';
import {
  PerceptionSystem,
  ResourceNodeSystem,
  SimEventBus,
  WorldRegularitiesSystem,
  WildlifeSystem,
  YggdrasilSystem,
} from '../body/index.js';
import { ActivityRegions, TiledEntities } from '../world/activity.js';
import type { BodyScale, WorldGeography } from '../world/geography.js';
import { GroundLayer } from '../world/GroundLayer.js';
import type { UnknownMaterials } from '../worlds/forager/unknownMaterials.js';
import { AgentMind } from '../agent/AgentMind.js';
import { CognitionLog } from '../scheduler/CognitionLog.js';
import { CognitionScheduler } from '../scheduler/CognitionScheduler.js';
import { LlmMind } from '../consciousness/LlmMind.js';
import { RuleIntern } from '../knowledge/KnowledgeStore.js';
import type { CognitionRecorder } from '../record/CognitionRecorder.js';
import { ScaffoldLedger } from '../record/ScaffoldLedger.js';
import { actionForCore } from '../contract/actions.js';
import { traitCurveValue } from '../contract/adapter.js';
import { WorldGate } from '../contract/gate.js';
import { encodePlan, liftPlan } from '../contract/wire.js';
import type { WireIntent } from '../contract/wire.js';
import type { CognitionDefaults, WorldAdapter } from '../contract/adapter.js';
import type { WorldEdges } from '../contract/edges.js';
import type { Goal, MindOutput, SimEvent, ThinkTrigger, Traits } from '../contract/types.js';
import type { Decider, DecisionListener, DecisionRecord, ModelDecision } from './decisions.js';
import { generationOf } from './kinship.js';
import { runFlagsFrom } from './options.js';
import type { ExperimentOptions, RunFlags } from './options.js';
import { installEventPipeline } from './EventPipeline.js';
import { createRecorder } from './recording.js';
import { RunCounters } from './RunCounters.js';
import type { BirthRecord, ObservedEntity, RuntimeView } from './RuntimeView.js';
import type { Scenario } from './Scenario.js';
import { SettledWorld } from './settled.js';
import type { WildlifeRules } from '../body/WildlifeSystem.js';
import { enrichCulture } from './promptCulture.js';
import { CoPresenceSystem } from './society/CoPresence.js';
import { ReproductionSystem } from './society/Reproduction.js';
import type { NarrativeAuthor, SocietyHost, SocietySystem } from './society/SocietySystem.js';

/** Cognition parameters from a being's temperament (inherited by kids) — the
 *  world declares the curves, the host reads them. */
function mindOptions(d: CognitionDefaults, tr: Traits): { thinkInterval: number; consolidateInterval: number; memoryHotCapacity: number } {
  return {
    thinkInterval: traitCurveValue(d.thinkInterval, tr),
    consolidateInterval: traitCurveValue(d.consolidateInterval, tr),
    memoryHotCapacity: traitCurveValue(d.memoryHotCapacity, tr),
  };
}

/**
 * THE SIMULATION ITSELF, and nothing else.
 *
 * It owns the world, the body systems, the event bus, the mind registry, the
 * fixed-timestep loop and its per-tick order, the event→memory pipeline, and
 * the scheduling glue that lets a slow mind land asynchronously. It does not
 * build worlds (a `Scenario` does), does not measure anything (the instrument
 * does, through `RuntimeView`), and does not intervene (`Interventions` does).
 *
 * Nothing here may import `analysis/` or `instrument/` —
 * `test/runner-layering.test.ts` fails the build if it ever does. That
 * direction is the whole point: a measurement that cannot be read back cannot
 * become the mechanism.
 */
export class SimRuntime implements RuntimeView, SocietyHost {
  readonly seed: string;
  /** What kind of place this is, as data — read by every mind it creates, by
   *  the event pipeline, by the recorder and by the clock. Never mutated. */
  readonly adapter: WorldAdapter;
  /**
   * THE SAME WORLD, AS ITS EDGES HOLD IT. The scenario's world factory hands
   * back two things: the adapter, which every mind reads, and this, which the
   * handful of components that sit at an edge are handed — the body edge
   * below, the event pipeline, the recorder. Nothing a mind holds can reach it
   * (round 4; see contract/edges.ts).
   */
  readonly edges: WorldEdges;
  /** The ground this run happens on — read by the body and the instrument,
   *  never by a mind. */
  readonly geography: WorldGeography;
  /** How far a metre is here. */
  readonly scale: BodyScale;
  readonly world = new World();
  readonly bus = new SimEventBus();
  readonly perception: PerceptionSystem;
  readonly body: YggdrasilSystem;
  /** The run's own ground edits (`ExperimentOptions.sharedGround`), or null when it keeps none. */
  readonly ground: GroundLayer | null;
  /** The run's unknown materials and their hidden table (`unknownMaterials`), or null. Read by the body and the
   *  researcher's discovery report, never by a mind. */
  readonly unknownMaterials: UnknownMaterials | null;
  readonly minds = new Map<number, AgentMind>();
  readonly agentIds: number[] = [];
  /**
   * Bodies a person outside the run drives (`Interventions.embodyPerson`). A
   * person's body is a `GahallianBody` like any being's, but it has no mind
   * and is not in `agentIds`: the roster, reproduction and every report skip it.
   */
  readonly people = new Set<number>();
  /** Phase 2: which beings are CONSCIOUS (LLM-driven). Empty = pure reflex world. */
  readonly conscious = new Set<number>();
  /** Phase 2: each conscious being's latest first-person thought (observed only). */
  readonly lastThought = new Map<number, string>();
  /** Kinship ledger (persisted — the event log is capped). Enables family detection. */
  readonly births: BirthRecord[] = [];
  readonly counters = new RunCounters();
  readonly flags: RunFlags;
  /** Every sanctioned intervention a driver makes, written down. Always on:
   *  it is bookkeeping beside the sim, never inside it. */
  readonly scaffold = new ScaffoldLedger();
  /**
   * THE HOST'S OWN EDGE. Each mind has a gate for what IT is handed; this one
   * counts what a host hands the WORLD from outside — today, the need-changes
   * an authored event carried that no being could feel. It is per run rather
   * than per being because an authored deed is nobody's.
   */
  readonly gate = new WorldGate();
  readonly cognitionLog: CognitionLog | null;
  readonly backendLabel: string;

  tick = 0;

  /** Nodes and animals as an instrument should see them — see `settled.ts`. */
  readonly settled: SettledWorld;

  /** Which tiles of the world are live this tick — see `world/activity.ts`. */
  private readonly tiles: ActivityRegions;
  private readonly resources: ResourceNodeSystem;
  private readonly regularities = new WorldRegularitiesSystem();
  private readonly wildlife: WildlifeRules;
  private readonly society: readonly SocietySystem[];
  private readonly narrator: NarrativeAuthor;
  // Optional LLM consciousness. When absent, agents run pure reflex.
  private readonly llm: LlmMind | null;
  private readonly scheduler: CognitionScheduler | null;
  /** Shared rule strings for the dead — see RuleIntern. Dies with the run. */
  private readonly tombstoneRules = new RuleIntern();
  private readonly recorder: CognitionRecorder | null;
  /** Set by `endRecording`: the run is closed and nothing more may act. */
  private recordingEnded = false;
  /**
   * The act this world uses to carry something SAID. A decision's utterances
   * become plan steps, and which step that is is the world's to say, not the
   * runner's — a world with no speech in it simply carries none.
   */
  private readonly speakAction: string | undefined;
  /** `ExperimentOptions.conversation`: model-driven beings reply to words they hear and remember their talk in prompts. */
  private readonly conversation: boolean;
  /** Who is told of each plan handed to a body (`onDecision`). Empty: no decision record is built. */
  private readonly decisionListeners = new Set<DecisionListener>();

  constructor(options: ExperimentOptions, scenario: Scenario) {
    const { seed, agentCount = 100, mindBackend } = options;
    this.seed = seed;
    this.adapter = scenario.adapter;
    this.edges = scenario.edges;
    this.speakAction = actionForCore(this.adapter, 'Say')?.id;
    this.geography = scenario.geography;
    this.scale = scenario.scale;
    this.flags = runFlagsFrom(options);
    this.conversation = options.conversation ?? false;
    const recording = options.recording;
    const activity = scenario.activity;
    this.tiles = Number.isFinite(activity.radius)
      ? ActivityRegions.within(this.geography.span, activity.tileSize, activity.radius)
      : ActivityRegions.everywhere(this.geography.span, activity.tileSize);
    this.settled = new SettledWorld(this.tiles, this);
    // Subscribed BEFORE the scenario furnishes the world, so it sees every
    // node the world is built with, not only the ones that sprout later.
    this.resources = new ResourceNodeSystem(
      this.tiles,
      new TiledEntities(this.world, this.tiles, ResourceNodeSystem.REGROWABLE),
    );
    // Terrain elevation feeds the `highland` context feature so mountains read
    // differently from the river valley (ore-in-highlands becomes discoverable).
    const geography = this.geography;
    this.ground = options.sharedGround
      ? new GroundLayer(options.groundCellSize ?? 1, options.groundBlockHeight ?? 1, (x, y) => geography.heightAt(x, y))
      : null;
    this.perception = new PerceptionSystem(scenario.terrain, this.scale, this.ground);
    if (options.groundMovement && !this.ground) throw new Error('groundMovement requires sharedGround');
    this.unknownMaterials = scenario.unknownMaterials ?? null;
    this.body = new YggdrasilSystem(
      this.perception,
      this.geography,
      this.scale,
      this.ground,
      options.groundMovement === true,
      this.unknownMaterials,
    );
    this.narrator = scenario.narrator(this);
    if (mindBackend) {
      this.cognitionLog = new CognitionLog();
      const log = this.cognitionLog;
      this.llm = new LlmMind(mindBackend, {
        // What carries a being when the model fails is THIS world's reflex
        // policy, named rather than defaulted (W1-B1 verifier, backlog 2).
        world: this.adapter,
        onCognition: (record) => {
          log.push(record);
          this.recorder?.attempt(record);
        },
        // The conditions of the act are frozen here, not when the answer lands:
        // while the model thinks, the miners rewrite the knowledge the prompt
        // quoted and a driver may provision the being. A record must hold what
        // the model was shown, and nothing that happened after.
        onPromptBuilt: (input, prompt) => this.recorder?.freezeInput(input, prompt),
        // Latency measures the MODEL, so it is wall-clock (LlmMind's default
        // when the host supplies none). Sim time is not a stopwatch; the tick
        // a thought belongs to rides in CognitionRecord.tick.
        ...(options.now ? { now: options.now } : {}),
      });
      this.scheduler = new CognitionScheduler({ maxConcurrent: 8 });
      this.backendLabel = mindBackend.modelId;
    } else {
      this.cognitionLog = null;
      this.llm = null;
      this.scheduler = null;
      this.backendLabel = 'reflex';
    }

    const built = scenario.build(this.world, this.tiles);
    this.wildlife = built.wildlife;
    // Cognition VARIES by personality, so no two minds are equal: the curious
    // think and act more often, the curious+ambitious learn faster and remember
    // more. Nothing assigns a role — but these differences let some become
    // knowledge-rich innovators/teachers while others stay foragers. Children
    // INHERIT these tendencies (blended from parents), so cognitive lineages
    // can form.
    for (const agent of built.founders) {
      this.admit(agent.id, (agent.components['GahallianBody'] as GahallianBody).traits);
    }
    // Order is the cadence: co-presence before reproduction, every tick that
    // divides their intervals. Both are locked by the goldens.
    this.society = [
      new CoPresenceSystem(this),
      new ReproductionSystem(this, scenario.demography, seed, this.geography, this.scale),
    ];

    this.recorder = createRecorder(this, {
      recording,
      worldId: scenario.worldId,
      flags: this.flags,
      agentCount,
      modelId: mindBackend?.modelId ?? 'reflex',
    });
    installEventPipeline(this, {
      world: this.adapter,
      edges: this.edges,
      narrator: this.narrator,
      leadership: this.flags.leadership,
      tombstoneRules: this.tombstoneRules,
      recorder: this.recorder,
    });
  }

  /** Advance the fixed-timestep loop by N ticks. */
  advance(ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      const tick = this.tick++;
      // Positions written from outside the body (a host relocating a being
      // between ticks) are re-homed here, before anything queries the world.
      // The tick schedules the periodic audit of the static set.
      this.world.spatial.reconcile(tick);
      // Which ground is live this tick. Read by everything below it, so it is
      // computed from where the beings ARE before anything else moves.
      this.tiles.update(this.world, tick);
      this.resources.step(this.world, tick);
      this.wildlife.step(this.world, tick, this.bus);
      this.regularities.step(this.world, tick, this.bus);
      this.body.step(this.world, tick, this.bus);
      // Sampled HERE, not at the end of the tick: reflex takes a finished plan
      // away the moment it is done, so a step later the outcome tracker would
      // see every completed plan as a replaced one.
      this.recorder?.tick(tick);
      for (const system of this.society) {
        if (tick % system.intervalTicks === 0 && tick > 0) system.step(tick);
      }

      for (const [agentId, mind] of this.minds) {
        const entity = this.world.getEntity(agentId);
        const body = entity?.components['GahallianBody'] as GahallianBody | undefined;
        if (!entity || !body?.alive) continue;

        if (mind.shouldConsolidate(tick)) mind.consolidate(tick);

        // Reflex keeps the agent acting the moment its plan runs dry —
        // it never waits on the (slow, async) LLM.
        if (body.planDone) {
          const snapshot = this.perception.snapshotFor(this.world, entity, tick);
          const view = this.perception.worldViewFor(this.world, entity, tick);
          const output = mind.think(snapshot, view, 'planCompleted');
          const plan = this.applyPlan(agentId, output);
          if (this.decisionListeners.size > 0 && plan) {
            this.reportDecision(tick, agentId, 'policy', 'planCompleted', mind.policyBranch, mind.goals, plan, null);
          }
        }

        // On the think cadence, consult consciousness asynchronously; when it
        // resolves, its plan overrides whatever reflex was doing. Phase 2: only
        // CONSCIOUS beings (born into the existing culture) consult the LLM —
        // the rest of the civilization runs on reflex. Without an LLM backend or
        // an empty conscious set this branch is inert (pure-reflex world).
        // With `conversation` on, words heard since its last think also set one
        // off (`wantsToReply`), at most once per REPLY_MIN_GAP_TICKS; either
        // way never while one is pending.
        if (!this.llm || !this.scheduler || !this.conscious.has(agentId) || this.scheduler.isPending(agentId)) continue;
        const periodic = mind.shouldThink(tick);
        const reply = !periodic && this.conversation && mind.wantsToReply(tick);
        if (periodic || reply) {
          const snapshot = this.perception.snapshotFor(this.world, entity, tick);
          const view = this.perception.worldViewFor(this.world, entity, tick);
          const trigger: ThinkTrigger = reply ? 'conversation' : 'periodic';
          const built = enrichCulture(this, mind.buildThinkInput(snapshot, view, trigger), agentId, mind, this.flags.offerMaking);
          const thinkInput = this.conversation ? { ...built, ...mind.talkContext(view) } : built;
          const submitted = this.scheduler.submit(
            agentId,
            () => this.llm!.complete(thinkInput),
            (output) => {
              // Once the recording has been closed nothing may still act: a
              // think applied after the last row is a world change with no
              // record anywhere, which is the one thing this item exists to
              // make impossible. Hosts drain with `settleCognition` first.
              if (this.recordingEnded) return;
              const live = this.agentBody(agentId);
              let resolved: MindOutput | null = null;
              let applied: readonly WireIntent[] | null = null;
              if (live?.alive) {
                // A conscious Gahallian may name itself, once, while still unnamed.
                if (output.name && live.name === '') live.name = output.name;
                // Its thought is OBSERVED ONLY — surfaced, never read back into state.
                if (output.thought) this.lastThought.set(agentId, output.thought);
                // What it SAYS is resolved against its own stores first, so a
                // conscious being can teach and retell — but only what it holds.
                resolved = mind.applyOutput(output);
                applied = this.applyPlan(agentId, resolved);
                if (this.decisionListeners.size > 0 && applied) {
                  this.reportModelDecision(agentId, tick, trigger, output, resolved, applied);
                }
              }
              // Recorded either way: a think that never reached the world is
              // still a think the model was paid for and can be scored on.
              this.recorder?.complete({
                beingId: agentId,
                parsed: output,
                appliedPlan: applied,
                resolved,
                tick: this.tick,
              });
            },
          );
          // Only a think that was really handed off counts (a full queue refuses it).
          if (submitted) mind.noteModelThink(tick, reply);
        }
      }
    }
  }

  /**
   * Hand a decision to the body; returns the plan array the body now owns.
   *
   * WHERE A PLAN MEETS ITS WORLD, AND THE ONLY PLACE IT DOES (W1-B4 round 4).
   * Three things happen here and their order is the whole of the seam:
   *
   *  1. `liftPlan` — a model's answer arrives carrying this world's own fields
   *     (`consciousness/schema.ts` may not hold a codec, so it yields them as
   *     written); this is the first point in the pipeline that holds the
   *     world's edges, so this is where they become one opaque place. A plan
   *     from the reflex path already carries places and passes through
   *     untouched.
   *  2. the GATE, which therefore judges the act the MIND decided — a place is
   *     a place to it, never two loose numbers.
   *  3. `encodePlan`, which writes them back out, because the body executes
   *     this world's own physics and has always been handed this world's own
   *     argument fields. Steps 1 and 3 are exact inverses, so a corpus row is
   *     the bytes it always was.
   */
  private applyPlan(agentId: number, output: MindOutput): WireIntent[] | null {
    const body = this.agentBody(agentId);
    if (!body) return null;
    const speak = this.speakAction;
    const composed: MindOutput['plan'] = liftPlan(this.edges.codec, [
      ...(speak === undefined ? [] : output.utterances.map((utterance) => ({ kind: speak, utterance }))),
      ...output.plan,
    ]);
    // THE OUTBOUND EDGE, named in one place (W1-B3). A plan leaves a mind
    // carrying opaque ids; the body executes this world's own narrow kinds. The
    // adapter is what says the two agree, so every step is held to it here — an
    // act this world does not declare is dropped and counted on the being's own
    // gate. An ARGUMENT the act does not declare is a question for the world
    // (`strictArgs`): this one's body answers for it, so the step goes through
    // untouched and its refusal is an event the being remembers. The rest of
    // the plan is handed over exactly as before, and the body still validates
    // every step against physics.
    return this.handToBody(body, composed, this.minds.get(agentId)?.gate);
  }

  /**
   * Steps 2 and 3 of `applyPlan`: the gate (when there is one), then this
   * world's own argument fields, then the body. Shared with `applyPersonPlan`
   * so a person's act meets its world exactly where a mind's does.
   */
  private handToBody(body: GahallianBody, composed: MindOutput['plan'], gate: WorldGate | undefined): WireIntent[] {
    const isPlace = this.edges.codec.isPlace;
    const admitted = gate ? composed.filter((intent) => gate.admitIntent(this.adapter, intent, isPlace)) : composed;
    const plan = encodePlan(this.edges.codec, admitted);
    this.body.setPlan(body, plan as unknown as BodyIntent[]);
    return plan;
  }

  /**
   * Hand a person's act to its body, through the same lift → gate → encode as
   * a mind's plan (`applyPlan`). The gate is the run's own (`gate`): a person's
   * act comes from outside, like an authored event. Returns the plan the body
   * now holds — empty when the gate refused the act — or null when `id` is not
   * a living person.
   */
  applyPersonPlan(id: number, plan: MindOutput['plan']): WireIntent[] | null {
    const body = this.agentBody(id);
    if (!this.people.has(id) || !body?.alive) return null;
    const handed = this.handToBody(body, liftPlan(this.edges.codec, plan), this.gate);
    if (this.decisionListeners.size > 0 && handed.length > 0) this.reportDecision(this.tick, id, 'person', null, null, [], handed, null);
    return handed;
  }

  // ─── Decisions (observed only) ────────────────────────────────────────────

  /** Be told of every plan handed to a body from now on, until the returned function is called. See `decisions.ts`. */
  onDecision(listener: DecisionListener): () => void {
    this.decisionListeners.add(listener);
    return () => {
      this.decisionListeners.delete(listener);
    };
  }

  /**
   * A model's think landed and its plan was handed over. Whether the model's
   * reply was used or the built-in policy stood in is read from this think's
   * own cognition record (logged before the reply was returned; one think per
   * being is in flight at a time, so it is the newest record for the being
   * asked at `askedAtTick`).
   */
  private reportModelDecision(
    agentId: number,
    askedAtTick: number,
    trigger: ThinkTrigger,
    output: MindOutput,
    resolved: MindOutput,
    plan: readonly WireIntent[],
  ): void {
    const logged = this.cognitionLog?.latestFor(agentId);
    const failed = logged !== undefined && logged.tick === askedAtTick && logged.fellBackToReflex;
    const model: ModelDecision = failed
      ? { askedAtTick, thought: null, utterances: [], failure: logged.error ?? 'the reply was not used (no error text recorded)' }
      : {
          askedAtTick,
          thought: output.thought ?? null,
          utterances: resolved.utterances.map((u) => ({ speechAct: u.speechAct, targetId: u.targetId ?? null, text: u.text ?? null })),
          failure: null,
        };
    const goals = this.minds.get(agentId)?.goals ?? [];
    this.reportDecision(this.tick, agentId, failed ? 'policy-after-model-failure' : 'model', trigger, null, goals, plan, model);
  }

  private reportDecision(
    tick: number,
    beingId: number,
    decider: Decider,
    trigger: ThinkTrigger | null,
    policyBranch: string | null,
    goals: readonly Goal[],
    plan: readonly WireIntent[],
    model: ModelDecision | null,
  ): void {
    const body = this.agentBody(beingId);
    const record: DecisionRecord = {
      tick,
      beingId,
      decider,
      trigger,
      policyBranch,
      needs: body ? ({ ...body.needs } as Record<string, number>) : {},
      goals: goals.map((g) => ({ id: g.id, description: g.description, need: g.need ?? null })),
      plan: plan.map((step) => (step.utterance ? { ...step, utterance: { ...step.utterance } } : { ...step })),
      model,
    };
    for (const listener of this.decisionListeners) listener(record);
  }

  // ─── Roster ───────────────────────────────────────────────────────────────

  /** Put a newly created being on the roster and give it a mind. */
  admit(agentId: number, traits: Traits): void {
    this.agentIds.push(agentId);
    this.minds.set(
      agentId,
      new AgentMind(agentId, this.adapter, {
        ...mindOptions(this.adapter.cognitionDefaults, traits),
        mythBehavior: this.flags.mythBehavior,
        craftLearning: this.flags.craftLearning,
        provenance: this.flags.provenance,
      }),
    );
  }

  recordBirth(birth: BirthRecord): void {
    this.counters.birthCount++;
    this.births.push(birth);
  }

  // ─── Reads (the runtime's own; the instrument sees these through RuntimeView) ──

  agentEntity(id: number): Entity | undefined {
    return this.world.getEntity(id);
  }

  agentBody(id: number): GahallianBody | undefined {
    return this.agentEntity(id)?.components['GahallianBody'] as GahallianBody | undefined;
  }

  positionOf(id: number): { x: number; y: number } | undefined {
    return this.agentEntity(id)?.components['Transform2D'] as { x: number; y: number } | undefined;
  }

  each(component: string, visit: (entity: ObservedEntity) => void): void {
    this.world.spatial.each(component, visit);
  }

  get eventLog(): readonly SimEvent[] {
    return this.counters.eventLog;
  }

  aliveCount(): number {
    let alive = 0;
    for (const id of this.agentIds) {
      const body = this.agentBody(id);
      if (body?.alive) alive++;
    }
    return alive;
  }

  nameOf(agentId: number): string {
    const body = this.agentBody(agentId);
    if (!body) return agentId === 0 ? 'world' : `#${agentId}`;
    return body.name && body.name.length ? body.name : `Gahallian #${agentId}`;
  }

  generationOf(id: number): number {
    return generationOf(this.births, id);
  }

  day(): number {
    return Math.floor(this.tick / this.adapter.time.ticksPerDay) + 1;
  }

  /** Year of the sim, 1-based — the unit cultural phenomena actually live at. */
  year(): number {
    return Math.floor(this.tick / this.adapter.time.ticksPerYear) + 1;
  }

  /** Current season name (winter is the real challenge). */
  season(): string {
    return this.adapter.time.seasonAt(this.tick);
  }

  /** Fractional years elapsed — for year-scale checkpoints and reporting. */
  yearsElapsed(): number {
    return this.tick / this.adapter.time.ticksPerYear;
  }

  // ─── Cognition lifecycle ──────────────────────────────────────────────────

  cognitionPending(): number {
    return this.scheduler?.activeCount ?? 0;
  }

  /** True while a model think for this being is queued or in flight. */
  thinkPending(id: number): boolean {
    return this.scheduler?.isPending(id) ?? false;
  }

  /**
   * Wait for the thinks already in flight to land, so a run can be closed with
   * nothing outstanding. Bounded: a wedged backend must not hang a host.
   */
  async settleCognition(timeoutMs = 10_000): Promise<boolean> {
    if (!this.scheduler) return true;
    const deadline = Date.now() + timeoutMs;
    while (this.cognitionPending() > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
    return this.cognitionPending() === 0;
  }

  /**
   * Close the recording: anything still in flight is written as an explicitly
   * unanswered row, open outcome windows resolve, and the manifest gets counts
   * that reconcile. From here no further think may reach the world, so drain
   * with `settleCognition` first if the results still matter. Safe to call
   * twice; a run without recording ignores it entirely.
   */
  endRecording(): void {
    if (!this.recorder) return;
    this.recordingEnded = true;
    this.recorder.end();
  }

  /** Non-null once a sink write has thrown — the corpus is then incomplete. */
  get recordingFailure(): string | null {
    return this.recorder?.failureReason ?? null;
  }
}
