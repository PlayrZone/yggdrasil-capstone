import type { World } from '../core/World.js';
import type { Entity } from '../core/Entity.js';
import type { GahallianBody } from '../body/GahallianBody.js';
import type { SimEventBus } from '../body/SimEventBus.js';
import type { PerceptionSystem } from '../body/PerceptionSystem.js';
import type { YggdrasilSystem } from '../body/YggdrasilSystem.js';
import type { AgentMind } from '../agent/AgentMind.js';
import type { CognitionLog } from '../scheduler/CognitionLog.js';
import type { ProvenanceLevel } from '../learning/ILearner.js';
import type { SimEvent } from '../contract/types.js';
import type { Needs, ObjectKind } from '../worlds/forager/types.js';
import type { AgentKnowledge } from '../analysis/diffusion.js';
import type { ArchetypeResult } from '../analysis/archetype.js';
import type { SocietyReport } from '../analysis/society.js';
import type { CultureReport } from '../analysis/culture.js';
import type { MythReport } from '../analysis/myth.js';
import type { SacredPlacesReport } from '../analysis/sacredPlaces.js';
import type { ExperimentOptions } from './options.js';
import { SimRuntime } from './Runtime.js';
import { Interventions, hearersOf, seenBy } from './Interventions.js';
import type { Hearer, PersonCommandResult, PersonIntent } from './Interventions.js';
import type { DecisionListener } from './decisions.js';
import type { OutsideInput, SavedOptions } from './replay.js';
import type { PersonLedgerEntry } from '../record/types.js';
import { scenarioFor } from './Scenario.js';
import type { BirthRecord, SettledView } from './RuntimeView.js';
import type { WorldGeography } from '../world/geography.js';
import type { GroundCell } from '../world/GroundLayer.js';
import * as instrument from './instrument/index.js';
import { DiscoveryTally, discoveryReport } from './instrument/discovery.js';
import type { DiscoveryReport } from './instrument/discovery.js';
import type {
  AgentDetail,
  AgentInfo,
  AnalysisSnapshot,
  BeliefBehaviorReport,
  ConsciousState,
  InstitutionsReport,
  LeadershipReport,
} from './instrument/index.js';

export { FORAGER_CONTINENT, TRUE_SCALE_CONTINENT } from './options.js';
export type { ExperimentOptions, RecordingOptions, ScenarioId } from './options.js';
export type { AgentInfo } from './instrument/index.js';
export type { DiscoveryReport, DiscoveryRow, DiscoveryRule } from './instrument/discovery.js';

/**
 * The headless experiment host: composes the Body (world physics + bodies)
 * with the Minds (memory · learning · knowledge · consciousness) in one
 * process and advances a fixed-timestep loop. This is the unit of research —
 * every run is reproducible from its seed and recordable to the research DB.
 *
 * The sim never blocks on the LLM: reflex keeps each agent acting the moment
 * its plan runs dry, and consciousness (when a backend is supplied) resolves
 * asynchronously through the scheduler and overrides reflex when it lands.
 *
 * SINCE W1-A THIS IS A FACADE, and nothing else. The parts it composes —
 *  · `Scenario`      what world exists and who is born into it
 *  · `SimRuntime`    the world, the tick loop, the event→memory pipeline
 *  · society systems co-presence, reproduction, the telling of tales
 *  · `Interventions` the sanctioned, ledger-written ways a driver may intrude
 *  · `instrument/`   every report and observatory read, over a read-only view
 * — are described in `runner/README.md`. The public surface below is unchanged
 * from before the split, because `packages/lab`, `packages/mcp`, the bench and
 * the goldens all speak it.
 */
export class Experiment {
  private readonly rt: SimRuntime;
  private readonly interventions: Interventions;
  /** Counts for the discovery report, from the run's events; only with unknown materials. */
  private readonly discovery: DiscoveryTally | null = null;
  /** The options as created, less the backend, clock and recording (a JSON copy) — what a save holds (`runner/replay.ts`). */
  private readonly createdWith: SavedOptions;
  /** Every input from outside that changed the run, in order, with its tick (`runner/replay.ts`). */
  private readonly inputs: OutsideInput[] = [];
  private personEntriesSeen = 0;
  /** The first intervention the input log does not keep, in words; such a run cannot be restored by replay. */
  private unlogged: string | null = null;

  constructor(options: ExperimentOptions) {
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(options)) {
      if (key !== 'mindBackend' && key !== 'now' && key !== 'recording' && value !== undefined) kept[key] = value;
    }
    this.createdWith = JSON.parse(JSON.stringify(kept)) as SavedOptions;
    const scenario = scenarioFor(options);
    this.rt = new SimRuntime(options, scenario);
    this.interventions = new Interventions(this.rt);
    const unknown = this.rt.unknownMaterials;
    if (unknown) {
      const tally = new DiscoveryTally(unknown);
      this.rt.bus.on((e) => tally.observe(e));
      this.discovery = tally;
    }
  }

  // ─── The simulation ───────────────────────────────────────────────────────

  get seed(): string {
    return this.rt.seed;
  }

  /** Which world this run happens in — its id, extents, relief and water. */
  get geography(): WorldGeography {
    return this.rt.geography;
  }

  get world(): World {
    return this.rt.world;
  }

  get bus(): SimEventBus {
    return this.rt.bus;
  }

  get perception(): PerceptionSystem {
    return this.rt.perception;
  }

  get body(): YggdrasilSystem {
    return this.rt.body;
  }

  get minds(): Map<number, AgentMind> {
    return this.rt.minds;
  }

  get agentIds(): number[] {
    return this.rt.agentIds;
  }

  /** Phase 2: which beings are CONSCIOUS (LLM-driven). Empty = pure reflex world. */
  get conscious(): Set<number> {
    return this.rt.conscious;
  }

  /** Phase 2: each conscious being's latest first-person thought (observed only). */
  get lastThought(): Map<number, string> {
    return this.rt.lastThought;
  }

  /** Kinship ledger (persisted — the event log is capped). Enables family detection. */
  get births(): BirthRecord[] {
    return this.rt.births;
  }

  /** Instrumentation level for belief evidence — see ExperimentOptions. */
  get provenanceLevel(): ProvenanceLevel {
    return this.rt.flags.provenance;
  }

  get tick(): number {
    return this.rt.tick;
  }

  /**
   * Nodes and animals as they would be at the last tick simulated, rather than
   * as the components happen to hold them — see `runner/settled.ts`. The read
   * every omniscient reader (the lab, a report, a fingerprint) must use, and
   * what makes those reads independent of the activation radius.
   */
  get settled(): SettledView {
    return this.rt.settled;
  }

  get cognitionLog(): CognitionLog | null {
    return this.rt.cognitionLog;
  }

  get backendLabel(): string {
    return this.rt.backendLabel;
  }

  /** Advance the fixed-timestep loop by N ticks. */
  advance(ticks: number): void {
    this.rt.advance(ticks);
  }

  // ─── Run counters (the event log is capped; these are not) ─────────────────

  get eventCount(): number {
    return this.rt.counters.eventCount;
  }

  get eventLog(): SimEvent[] {
    return this.rt.counters.eventLog;
  }

  get birthCount(): number {
    return this.rt.counters.birthCount;
  }

  get deathsByCause(): Record<string, number> {
    return this.rt.counters.deathsByCause;
  }

  get exchangeCount(): number {
    return this.rt.counters.exchangeCount;
  }

  get conflictCount(): number {
    return this.rt.counters.conflictCount;
  }

  get sicknessCount(): number {
    return this.rt.counters.sicknessCount;
  }

  get shareCount(): number {
    return this.rt.counters.shareCount;
  }

  get seedPlantCount(): number {
    return this.rt.counters.seedPlantCount;
  }

  get sproutCount(): number {
    return this.rt.counters.sproutCount;
  }

  get buildCount(): number {
    return this.rt.counters.buildCount;
  }

  /** Phase 3 Exp 1: per-agent count of crafts COMPLETED (actor of a Crafted event). */
  get craftsByAgent(): Map<number, number> {
    return this.rt.counters.craftsByAgent;
  }

  // ─── Runtime reads ────────────────────────────────────────────────────────

  agentEntity(id: number): Entity | undefined {
    return this.rt.agentEntity(id);
  }

  agentBody(id: number): GahallianBody | undefined {
    return this.rt.agentBody(id);
  }

  aliveCount(): number {
    return this.rt.aliveCount();
  }

  nameOf(agentId: number): string {
    return this.rt.nameOf(agentId);
  }

  generationOf(id: number): number {
    return this.rt.generationOf(id);
  }

  day(): number {
    return this.rt.day();
  }

  year(): number {
    return this.rt.year();
  }

  season(): string {
    return this.rt.season();
  }

  yearsElapsed(): number {
    return this.rt.yearsElapsed();
  }

  cognitionPending(): number {
    return this.rt.cognitionPending();
  }

  /** True while a model think for this being is queued or in flight (one at most per being). */
  thinkPending(id: number): boolean {
    return this.rt.thinkPending(id);
  }

  /** A being's think cadence in ticks (a model-driven being's periodic think), or null without a mind. */
  thinkEvery(id: number): number | null {
    return this.rt.minds.get(id)?.thinkEvery ?? null;
  }

  settleCognition(timeoutMs = 10_000): Promise<boolean> {
    return this.rt.settleCognition(timeoutMs);
  }

  endRecording(): void {
    this.rt.endRecording();
  }

  /** Non-null once a sink write has thrown — the corpus is then incomplete. */
  get recordingFailure(): string | null {
    return this.rt.recordingFailure;
  }

  // ─── Sanctioned interventions (recorded in the scaffold ledger) ────────────

  makeConscious(id: number): boolean {
    const done = this.interventions.makeConscious(id);
    if (done) this.inputs.push({ tick: this.tick, kind: 'model-mind', id });
    return done;
  }

  provisionNeeds(ids: Iterable<number>, patch: Partial<Needs> & { health?: number; clearSickness?: boolean }): number {
    this.unlog('provisionNeeds');
    return this.interventions.provisionNeeds(ids, patch);
  }

  grantItems(id: number, items: Partial<Record<ObjectKind, number>>, mode: 'floor' | 'add' = 'floor'): boolean {
    this.unlog('grantItems');
    return this.interventions.grantItems(id, items, mode);
  }

  relocate(id: number, x: number, y: number): boolean {
    this.unlog('relocate');
    return this.interventions.relocate(id, x, y);
  }

  authorEvent(event: SimEvent): number {
    this.unlog('authorEvent');
    return this.interventions.authorEvent(event);
  }

  seedMyth(text: string, opts: { id?: string; x?: number; y?: number; timesHeard?: number; toAgentIds?: number[] } = {}): void {
    this.unlog('seedMyth');
    this.interventions.seedMyth(text, opts);
  }

  seedRecipe(output: ObjectKind, toAgentIds: number[]): void {
    this.unlog('seedRecipe');
    this.interventions.seedRecipe(output, toAgentIds);
  }

  giveIdea(text: string, target: number | 'all'): number {
    const reached = this.interventions.giveIdea(text, target);
    if (text.trim()) this.inputs.push({ tick: this.tick, kind: 'idea', text, target, reached });
    return reached;
  }

  /** The person outside the run says `text` at (x, y); see `Interventions.sayAt`. */
  sayAt(text: string, x: number, y: number, targetId?: number): Hearer[] | null {
    const hearers = this.interventions.sayAt(text, x, y, targetId);
    if (hearers) {
      const target = typeof targetId === 'number' && Number.isFinite(targetId) ? { targetId } : {};
      this.inputs.push({ tick: this.tick, kind: 'say', text, x, y, ...target });
    }
    return hearers;
  }

  /** Who is in earshot of an utterance event right now (read only); see `hearersOf`. */
  hearersOf(event: SimEvent): Hearer[] {
    return hearersOf(this.rt, event);
  }

  /** A person enters the run as a body (no mind, not on the roster); see `Interventions.embodyPerson`. */
  embodyPerson(at: { x: number; y: number; name?: string }): number | null {
    const id = this.interventions.embodyPerson(at);
    this.logPersonEntries();
    return id;
  }

  removePerson(id: number): boolean {
    const done = this.interventions.removePerson(id);
    this.logPersonEntries();
    return done;
  }

  /** One act for a person's body, through the same gate a mind's plan takes; see `Interventions.commandPerson`. */
  commandPerson(id: number, intent: PersonIntent): PersonCommandResult {
    const result = this.interventions.commandPerson(id, intent);
    this.logPersonEntries();
    return result;
  }

  // ─── Save and restore by replay (`runner/replay.ts`) ─────────────────────────

  /** The options this run was created with, less the backend, clock and recording (a copy). */
  createdOptions(): SavedOptions {
    return JSON.parse(JSON.stringify(this.createdWith)) as SavedOptions;
  }

  /** Every input from outside that changed the run, in order, with its tick (a copy). */
  inputLog(): OutsideInput[] {
    return JSON.parse(JSON.stringify(this.inputs)) as OutsideInput[];
  }

  get inputCount(): number {
    return this.inputs.length;
  }

  /** Why this run cannot be restored by replay (an intervention the input log does not keep), or null. */
  get replayBlocker(): string | null {
    return this.unlogged;
  }

  /** A person's acts go into the input log exactly as the person ledger wrote them (only those that changed the run are written there). */
  private logPersonEntries(): void {
    for (const entry of this.rt.scaffold.personEntriesFrom(this.personEntriesSeen)) this.inputs.push({ tick: entry.tick, kind: 'person', entry });
    this.personEntriesSeen = this.rt.scaffold.personCount;
  }

  private unlog(what: string): void {
    this.unlogged ??= `${what} was used at tick ${this.tick}, and the input log does not keep it`;
  }

  /** The bodies people drive in this run (entity ids). */
  get people(): ReadonlySet<number> {
    return this.rt.people;
  }

  /** The beings whose perception includes this person's body now, with distances (read only); see `seenBy`. */
  seenBy(personId: number): Hearer[] {
    return seenBy(this.rt, personId);
  }

  // ─── The run's ground edits (`sharedGround`; read only) ──────────────────────

  /** The ground cell and block size in metres, or null when this run keeps no ground edits. */
  get groundGrid(): { cellSize: number; blockHeight: number } | null {
    const g = this.rt.ground;
    return g ? { cellSize: g.cellSize, blockHeight: g.blockHeight } : null;
  }

  /** Every ground cell that differs from the natural ground now, in the order first edited (empty without shared ground). */
  groundEdits(): GroundCell[] {
    return this.rt.ground?.edited() ?? [];
  }

  /** The cells changed after `cursor` (0 = since the start; cells back to natural included) and the cursor to pass next time. */
  groundChangesSince(cursor: number): { cursor: number; cells: GroundCell[] } {
    return this.rt.ground?.changedSince(cursor) ?? { cursor: 0, cells: [] };
  }

  /** Be told of every plan handed to a body from now on (observed only); returns the unsubscribe. See `runner/decisions.ts`. */
  onDecision(listener: DecisionListener): () => void {
    return this.rt.onDecision(listener);
  }

  /** Every enter, leave and command of a person, in order, with ticks. */
  personLog(): PersonLedgerEntry[] {
    return this.rt.scaffold.personLog();
  }

  // ─── The instrument (reads a RuntimeView; never read back into the sim) ────

  agentInfos(): AgentInfo[] {
    return instrument.agentInfos(this.rt);
  }

  agentDetail(id: number): AgentDetail | null {
    return instrument.agentDetail(this.rt, id);
  }

  consciousState(id: number): ConsciousState | null {
    return instrument.consciousState(this.rt, id);
  }

  animals(): { id: number; x: number; y: number; kind: string }[] {
    return instrument.animals(this.rt);
  }

  resourceNodes(): { id: number; x: number; y: number; kind: string; stock: number }[] {
    return instrument.resourceNodes(this.rt);
  }

  structures(): { id: number; x: number; y: number; kind: string; builtBy: number }[] {
    return instrument.structures(this.rt);
  }

  recentEvents(limit: number): SimEvent[] {
    return instrument.recentEvents(this.rt, limit);
  }

  recipeHolders(output: ObjectKind): number[] {
    return instrument.recipeHolders(this.rt, output);
  }

  agentKnowledge(): AgentKnowledge[] {
    return instrument.agentKnowledge(this.rt);
  }

  archetypeOf(agentId: number): ArchetypeResult | null {
    return instrument.archetypeOf(this.rt, agentId);
  }

  totalKnowledge(): number {
    return instrument.totalKnowledge(this.rt);
  }

  analysis(): AnalysisSnapshot {
    return instrument.analysis(this.rt);
  }

  society(): SocietyReport {
    return instrument.society(this.rt);
  }

  culture(): CultureReport {
    return instrument.culture(this.rt);
  }

  myth(): MythReport {
    return instrument.myth(this.rt);
  }

  sacredPlaces(): SacredPlacesReport {
    return instrument.sacredPlaces(this.rt);
  }

  leadership(): LeadershipReport {
    return instrument.leadership(this.rt);
  }

  institutions(): InstitutionsReport {
    return instrument.institutions(this.rt);
  }

  beliefBehavior(): BeliefBehaviorReport {
    return instrument.beliefBehavior(this.rt);
  }

  /**
   * The researcher's report on the unknown materials (`unknownMaterials`), or null
   * without them: the hidden table, and per body and material what it gathered,
   * ate and suffered, the rules it holds about it (graded against the table) and
   * what it was told. Read only. It contains the secret: never hand it to a mind.
   */
  discoveryReport(): DiscoveryReport | null {
    const unknown = this.rt.unknownMaterials;
    return unknown && this.discovery ? discoveryReport(this.rt, unknown, this.discovery, this.rt.people) : null;
  }
}
