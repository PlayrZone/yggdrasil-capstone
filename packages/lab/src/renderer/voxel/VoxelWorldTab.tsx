import React, { useEffect, useRef, useState } from 'react';
import { createLabVoxelView, labGroundBlockM } from '@gahalla/lab-voxel-view';
import {
  BLOCKED_TICKS_LIMIT,
  BODY_SPACING,
  CLASSIC_SCALE,
  CLIMB_LIMIT_BLOCKS,
  DROP_LIMIT_BLOCKS,
  GROUND_MAX_DEPTH,
  GROUND_MAX_HEIGHT,
  TICKS_PER_DAY,
  UTTERANCE_TEXT_MAX,
  WORLD,
  isNight,
} from '@yggdrasil/engine';
import type { SimClient } from '../sim/client.js';
import {
  GOAL_NONE,
  KIND_UNKNOWN,
  LAB_GROUND_MOVEMENT,
  goalWord,
  type AgentDetail,
  type DiscoveryWire,
  type MindRow,
  type PersonFrame,
  type SpeechEvent,
  type SpeechHearer,
  type WorldMessage,
} from '../sim/protocol.js';
import { BeliefLists, ModelCallsStatus, useModelCalls } from '../MindViews.js';
import { InspectionPanel } from '../InspectionView.js';
import { cadence, MIND_REFUSALS, modelControl, perMinuteText } from '../minds.js';
import { mergeGround } from './groundCells.js';
import { conditionWord, displayName, movingFor, nextFrameAt, readableActivity, targetFps } from '../beings.js';
import type {
  VoxelAnimal,
  VoxelBeing,
  VoxelGroundCell,
  VoxelResources,
  VoxelStructure,
  VoxelViewHandle,
  VoxelViewState,
} from './seam.js';

/**
 * The ground cell and block height the lab's runs are made with, metres: the
 * block view's cube when the Gahalla view is built in, so one run cell is one
 * block column; null (the engine's default) without it.
 */
export const RUN_GROUND_BLOCK_M: number | null = labGroundBlockM;

/** How far one Q / E press turns the camera. */
const TURN_STEP = Math.PI / 12;
/** The run items a body can place as a block (the run refuses anything else). */
const PLACEABLE = ['stone', 'clay', 'wood'];
/** Run ticks per real second at 1× (one sim-day of 2400 ticks per 2 real hours, `sim/host.ts`). */
const TICKS_PER_SECOND_AT_1X = 2400 / 7200;
/** A being's walk in the run, metres per run tick (the lab runs the classic scale). */
const BEING_WALK_M_PER_TICK = CLASSIC_SCALE.moveSpeed;
/** Where Enter the world asks the run to put the body: this many metres east of the being the view is on. */
const ENTER_BESIDE_M = 1.5;
/** Utterances kept in the transcript, newest first. */
const TRANSCRIPT_MAX = 30;
/** Up to this many living beings, the tab lists what every one carries; above it, only the followed being's. */
const CARRIED_ALL_MAX = 8;
/** While a walk key is held and the run is running, a fresh MoveTo goes to the run this often, ms. */
const MOVE_RESEND_MS = 400;
/** How far ahead of the body a walk key aims, metres (more than the run's 1 m arrival distance). */
const MOVE_AHEAD_M = 4;
/** What the run said about the person's own acts, newest first, kept this many. */
const PERSON_NOTES_MAX = 8;
/** How often the inspected being's three belief lists are re-read from the run, ms. */
const BELIEFS_POLL_MS = 1000;

/** The run's hearing radius at a tick (its perception radius, classic scale), metres. */
function hearingRadius(tick: number): number {
  return isNight(tick) ? CLASSIC_SCALE.perceptionNight : CLASSIC_SCALE.perceptionDay;
}

/** One utterance as the transcript shows it. */
interface TranscriptLine {
  key: number;
  tick: number;
  speaker: number | 'person';
  /** The speaker was the person's body in the run. */
  byYourBody: boolean;
  speechAct: string;
  text: string | null;
  /** A language model wrote these words for the speaker (`SpeechEvent.byModel`). */
  byModel: boolean;
  hearers: readonly SpeechHearer[];
  hearersTotal: number;
  /** Whether the person had a body in the run when it was said. */
  personIn: boolean;
}

function transcriptLine(key: number, s: SpeechEvent, personIn: boolean): TranscriptLine {
  return {
    key, tick: s.tick, speaker: s.speaker, byYourBody: s.byPersonBody === true, speechAct: s.speechAct, text: s.text,
    byModel: s.byModel === true, hearers: s.hearers, hearersTotal: s.hearersTotal, personIn,
  };
}

/** One line of what the run said about the person's acts. */
interface PersonNote {
  key: number;
  text: string;
}

/** Items as the beings' list shows them: "wood 2, berry 1". */
function itemsText(items: Record<string, number>): string {
  const list = Object.entries(items);
  return list.length === 0 ? 'carries nothing' : list.map(([kind, n]) => `${kind} ${n}`).join(', ');
}

/** What was said, labelled for what it is: shared rules and stories are the engine copying a store, not language. */
function wordsOf(l: TranscriptLine): React.ReactNode {
  const quoted = l.text === null ? null : <>“{l.text}”</>;
  const bySomeone = l.speaker !== 'person' && !l.byYourBody;
  if (bySomeone && l.byModel) return <>{quoted ?? '(no words)'} <i>· written by its language model</i></>;
  if (l.speechAct === 'share-knowledge') {
    return <>the engine passing on a rule this being holds{quoted ? <> — words filled into a template from that rule, not language: {quoted}</> : ' (no words)'}</>;
  }
  if (l.speechAct === 'share-episode') {
    return <>the engine retelling a story this being carries{quoted ? <>: {quoted}</> : ' (no words)'}</>;
  }
  if (bySomeone && quoted) return <>{quoted} <i>· the built-in policy&apos;s line, not a model&apos;s</i></>;
  return quoted ?? '(no words)';
}

/** The view's state as the caption shows it: positions to 0.1 m, so walking re-renders the caption at most every 0.1 m. */
function captionKey(s: VoxelViewState): string {
  return JSON.stringify({
    ...s,
    person: s.person && { x: Math.round(s.person.x * 10), y: Math.round(s.person.y * 10) },
    lastWindowBuildMs: s.lastWindowBuildMs === null ? null : Math.round(s.lastWindowBuildMs),
  });
}

/** -1..1 walk input from the movement keys held down. */
function moveFrom(keys: ReadonlySet<string>): { forward: number; right: number } {
  return {
    forward: (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0),
    right: (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0),
  };
}

/** The last thing a frame said about one being. Dead or dropped beings keep their last record, marked not alive. */
interface Seen {
  id: number;
  x: number;
  y: number;
  alive: boolean;
  status: string;
  moving: boolean;
}

function statusOf(act: number, goal: number, cond: number): string {
  const doing = readableActivity(act, 'near') ?? 'standing';
  const aim = goal === GOAL_NONE ? 'no plan' : `goal: ${goalWord(goal) ?? '?'}`;
  return `${doing} · ${aim} · ${conditionWord(cond, act)}`;
}

function labelOf(id: number, name: string | undefined): string {
  const d = displayName(id, name);
  return d.selfChosen ? `#${id} ${d.text}` : `#${id} (${d.text})`;
}

/**
 * Which beings think with the language model, what that costs, and what a
 * model-driven being does while its call is out — the truth about the switch,
 * on the screen where the switch is.
 */
function MindsSection(props: {
  rows: readonly MindRow[];
  mult: number;
  control: { enabled: boolean; reason: string | null };
  calls: ReturnType<typeof useModelCalls>;
  note: string | null;
  nameOf: (id: number) => string;
  inspectId: number | null;
  onInspect: (id: number | null) => void;
  onModel: (id: number) => void;
}): React.ReactElement {
  const { rows, mult, control, nameOf } = props;
  const modelRows = rows.filter((r) => r.model);
  const ticksPerSecond = TICKS_PER_SECOND_AT_1X * mult;
  const perMinute = modelRows.reduce((sum, r) => sum + cadence(r.thinkEvery, mult).perMinute, 0);
  const every = rows.map((r) => r.thinkEvery).filter((n) => n > 0);
  const lo = every.length > 0 ? Math.min(...every) : 0;
  const hi = every.length > 0 ? Math.max(...every) : 0;
  const replyGap = cadence(0, mult).replyGap;
  return (
    <div className="vcarried vminds">
      <b>Minds</b> — each living being runs on the built-in policy unless you switch it to the language model.{' '}
      <ModelCallsStatus report={props.calls} nameOf={nameOf} />
      {!control.enabled && <p className="vwarn">The language model cannot be chosen now: {control.reason}.</p>}
      {props.note && <p className="vnote">{props.note}</p>}
      <p className="vnote">
        A switch is for the rest of this run: the engine has no way to give a being back to the built-in policy, so the choice cannot
        be undone until a new world. A model-driven being thinks once every <b>{lo === hi ? lo : `${lo}–${hi}`}</b> run ticks (its own
        interval, from its curiosity) — one call per think, two when the first reply is refused or unreadable and the engine retries.
        When it hears words from another being or from you it thinks at the next tick instead of waiting, but never sooner
        than <b>{replyGap}</b> ticks after its last such reply. At {mult}× the run goes {ticksPerSecond.toFixed(ticksPerSecond < 10 ? 2 : 0)} ticks
        a second, so {modelRows.length === 0
          ? <>one model-driven being would make about <b>{perMinuteText(hi > 0 ? cadence(hi, mult).perMinute : 0)}</b>–<b>{perMinuteText(lo > 0 ? cadence(lo, mult).perMinute : 0)}</b> calls a minute on its interval alone</>
          : <>the {modelRows.length} model-driven being{modelRows.length === 1 ? '' : 's'} make about <b>{perMinuteText(perMinute)}</b> calls a minute on their intervals alone, more when they talk</>}.
      </p>
      <p className="vnote">
        <b>While its call is out</b> a model-driven being keeps acting on the built-in policy — it walks, eats, sleeps and can say a
        canned line — and it never has a second call out. When the reply lands, the model&apos;s plan replaces what it was doing, even if
        things have moved on since the prompt was written. A call takes real seconds, not run ticks: at {mult}× a 2-second call spans
        about <b>{Math.round(ticksPerSecond * 2).toLocaleString('en-US')}</b> ticks{hi > 0 && ticksPerSecond * 2 > hi ? <>, longer than a whole think interval, so at this speed the being is mostly run by the built-in policy and its answers arrive late</> : ''}.
        A refused or failed call is tried once more; then the being acts on its built-in policy and tries again at its next think.
      </p>
      {rows.length === 0
        ? <p className="vnote">no one alive.</p>
        : (
          <ul className="vmindlist">
            {rows.map((r) => (
              <li key={r.id}>
                <b>{nameOf(r.id)}</b>{' '}
                <select
                  aria-label={`mind of ${nameOf(r.id)}`}
                  value={r.model ? 'model' : 'policy'}
                  disabled={r.model || !control.enabled}
                  title={r.model ? 'cannot be switched back within a run' : control.reason ?? undefined}
                  onChange={(e) => { if (e.target.value === 'model') props.onModel(r.id); }}
                >
                  <option value="policy">mind: built-in policy</option>
                  <option value="model">mind: language model</option>
                </select>
                {r.model && (
                  <span className="t">
                    {' '}one think per {r.thinkEvery} ticks ≈ {perMinuteText(cadence(r.thinkEvery, mult).perMinute)} calls/min at {mult}×
                    {r.thinking ? ' · a call is out now (acting on the built-in policy meanwhile)' : ''}
                  </span>
                )}
                {r.model && r.thought && <span className="vnote"> · its model&apos;s last thought: “{r.thought}”</span>}
                {' '}<button aria-pressed={props.inspectId === r.id} onClick={() => props.onInspect(props.inspectId === r.id ? null : r.id)}>
                  {props.inspectId === r.id ? 'Hide what it holds' : 'What it holds'}
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

/** How often the unknown-materials report is re-read from the run, ms. */
const DISCOVERY_POLL_MS = 1000;
/** The researcher control's label, word for word. */
const REVEAL_LABEL = 'Reveal the hidden properties (researcher only — the beings never see this)';

/** How many of a resource kind's nodes lie inside the view's window (the world message's positions). */
function nodesInWindow(res: VoxelResources | null, kindName: string, w: { x0: number; y0: number; span: number } | null): number {
  if (!res || !w) return 0;
  const code = res.kinds.indexOf(kindName);
  if (code < 0) return 0;
  let n = 0;
  for (let i = 0; i < res.count; i++) {
    if (res.kind[i] !== code) continue;
    const x = res.pos[i * 2]!;
    const y = res.pos[i * 2 + 1]!;
    if (x >= w.x0 && x <= w.x0 + w.span && y >= w.y0 && y <= w.y0 + w.span) n++;
  }
  return n;
}

/**
 * The run's unknown materials: their names, how many of their nodes are in
 * view, and what the engine's discovery report says each being has done with
 * them and holds about them. The hidden table — what each one does when eaten,
 * and whether a rule is true of it — comes from the worker only while the
 * researcher control is on.
 */
function UnknownMaterialsSection(props: {
  materials: readonly { name: string; source: string }[];
  report: DiscoveryWire | null;
  reveal: boolean;
  onReveal: (on: boolean) => void;
  inView: (source: string) => number;
  nameOf: (id: number) => string;
}): React.ReactElement {
  const { report, reveal } = props;
  const byMaterial = new Map(report?.materials.map((m) => [m.name, m]) ?? []);
  return (
    <div className="vcarried">
      <b>Unknown materials in this run</b> — six kinds no being has met before. Their names are nonsense chosen by the run&apos;s
      material seed and say nothing about them; the beings see only the names.
      <ul>
        {props.materials.map((m) => {
          const r = byMaterial.get(m.name);
          return (
            <li key={m.name}>
              <b>{m.name}</b> (its nodes: <code>{m.source}</code>) — <b>{props.inView(m.source)}</b> nodes in view of {r?.nodes ?? '?'} in the world
              {reveal && r?.effect && (
                <span className="vwarn"> · hidden: eating one relieves hunger by {r.effect.hungerRelief}
                  {r.effect.sickTicks > 0 ? `, and sickens for ${r.effect.sickTicks} ticks` : ', and does not sicken'}</span>
              )}
            </li>
          );
        })}
      </ul>
      <label>
        <input type="checkbox" checked={reveal} onChange={(e) => props.onReveal(e.target.checked)} /> {REVEAL_LABEL}
      </label>
      <p className="vnote">
        <b>What the discovery report says</b> (the engine&apos;s, read from the run every {DISCOVERY_POLL_MS / 1000} s): for each being
        (and your body) that has gathered or eaten one of these, or holds a rule or was told words naming one — the counts, the hunger
        change those meals made, and the rules its own learners formed or it was told.{reveal ? ' Each rule is graded against the hidden table.' : ''}
      </p>
      {!report
        ? <p className="vnote">not answered yet.</p>
        : report.rows.length === 0
          ? <p className="vnote">no being has touched, learned or been told anything about them yet.</p>
          : (
            <ul>
              {report.rows.map((r) => (
                <li key={`${r.id}:${r.material}`}>
                  <b>{r.person ? 'your body' : props.nameOf(r.id)}</b> · {r.material}: gathered {r.gathered}, ate {r.eaten}
                  {r.sickened > 0 && <>, fell sick after {r.sickened}</>}, hunger change from those meals {r.hungerChange}
                  {r.toldInWords.length > 0 && <>, told about it in words {r.toldInWords.length}×</>}
                  {r.rules.length > 0 && (
                    <ul>
                      {r.rules.map((k) => (
                        <li key={k.ruleKey}>
                          “{k.statement}” — {k.status}, from {k.origin}{k.testimonyFrom !== undefined ? ` (${props.nameOf(k.testimonyFrom)})` : ''},
                          {' '}evidence {k.evidenceCount}, confidence {k.confidence.toFixed(2)}
                          {reveal && k.truth !== undefined && <span className="vwarn"> · against the hidden table: {k.truth}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
    </div>
  );
}

/**
 * The lab's own run, drawn on a Gahalla voxel world. Fed by the same sim-worker
 * frames as the World tab — no second simulation. Always mounted so it sees
 * every name update from the start of a run; the terrain is only built the
 * first time the tab is opened, and nothing is drawn while it is hidden.
 */
export function VoxelWorldTab({ client, active, running, hasKey, reveal, onReveal: setReveal }: {
  client: SimClient;
  active: boolean;
  running: boolean;
  hasKey: boolean;
  /** The researcher's reveal control (held by the app, which turns it off on every new world; export reads it too). */
  reveal: boolean;
  onReveal: (on: boolean) => void;
}): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelsRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<VoxelViewHandle | null>(null);
  const seen = useRef(new Map<number, Seen>());
  const names = useRef(new Map<number, string>());
  const runningRef = useRef(running);
  const tickRef = useRef(0);
  /** The current world's resource nodes, kept for a view built after the world message. */
  const resources = useRef<VoxelResources | null>(null);
  /** The current world's animal-kind table (frames append to it) and this frame's animals. */
  const animalKinds = useRef<string[]>([]);
  const animals = useRef<VoxelAnimal[]>([]);
  /** What each being carries (the run's own inventory, from frames) and the day that was last sent. */
  const carried = useRef(new Map<number, { items: Record<string, number>; day: number }>());
  const [, setCarriedVersion] = useState(0); // bumped so the list re-renders when an inventory changes
  /** The run's structures so far in this world, and the latest daylight, kept for a view built later. */
  const structures = useRef<VoxelStructure[]>([]);
  const daylight = useRef(1);
  /** The run's edited ground cells in this world, kept for a view built later; and the ground grid the world message gave. */
  const groundCells = useRef(new Map<string, VoxelGroundCell>());
  const [groundGrid, setGroundGrid] = useState<{ cellSize: number; blockHeight: number } | null>(null);
  /** The run item right-click places. */
  const [placeKind, setPlaceKind] = useState('stone');
  const [info, setInfo] = useState<VoxelViewHandle['info'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [counts, setCounts] = useState({ alive: 0, drawn: 0, seen: 0, day: 0, nodes: 0, animals: 0, animalsTotal: 0 });
  const [followed, setFollowed] = useState<number | null>(null);
  const [vstate, setVstate] = useState<VoxelViewState | null>(null);
  const vstateKey = useRef('');
  const inWorldRef = useRef(false);
  const held = useRef(new Set<string>());
  const [transcript, setTranscript] = useState<readonly TranscriptLine[]>([]);
  const lineSeq = useRef(0);
  const [sayText, setSayText] = useState('');
  /** The person's body as the run last reported it (null: none in the run), and that report re-rendered at 0.1 resolution. */
  const personRef = useRef<PersonFrame | null>(null);
  const [person, setPerson] = useState<PersonFrame | null>(null);
  const personKey = useRef('');
  const [personNotes, setPersonNotes] = useState<readonly PersonNote[]>([]);
  /** Latest stock of every node the run reported a change for, kept for a view built later. */
  const stocks = useRef(new Map<number, number>());
  /** Every living being's mind from the run's stats, the asked-for speed, and whether this run was built with a model. */
  const [minds, setMinds] = useState<{ rows: readonly MindRow[]; mult: number; runHasModel: boolean }>({ rows: [], mult: 1, runHasModel: false });
  const mindsKey = useRef('');
  const calls = useModelCalls(client);
  const [mindNote, setMindNote] = useState<string | null>(null);
  /** The being whose three belief lists are shown, and those lists as the run last answered. */
  const [inspectId, setInspectId] = useState<number | null>(null);
  const [inspected, setInspected] = useState<AgentDetail | null>(null);
  /** Who the person's Say is addressed to: null is everyone in earshot. */
  const [sayTo, setSayTo] = useState<number | null>(null);
  /** This run's unknown materials by name (null: none), the discovery report as last answered, and the researcher control. */
  const [unknown, setUnknown] = useState<WorldMessage['unknown']>(null);
  const [discovery, setDiscovery] = useState<DiscoveryWire | null>(null);

  useEffect(() => { runningRef.current = running; }, [running]);

  useEffect(() => {
    if (!active || !unknown) {
      setDiscovery(null);
      return;
    }
    let live = true;
    const read = (): void => {
      client.query({ name: 'discovery', reveal }).then(
        (d) => { if (live) setDiscovery(d); },
        () => { if (live) setDiscovery(null); },
      );
    };
    read();
    const timer = setInterval(read, DISCOVERY_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active, client, unknown, reveal]);

  useEffect(
    () =>
      client.onStats((s) => {
        const next = { rows: s.minds, mult: s.requestedMult, runHasModel: s.backend !== 'reflex' };
        const key = JSON.stringify(next);
        if (key === mindsKey.current) return;
        mindsKey.current = key;
        setMinds(next);
      }),
    [client],
  );

  useEffect(
    () =>
      client.onMindAnswer((a) => {
        setMindNote(a.accepted
          ? `#${a.id} now thinks with the language model`
          : `the run did not switch #${a.id}: ${MIND_REFUSALS[a.reason ?? ''] ?? a.reason ?? 'no reason given'}`);
      }),
    [client],
  );

  useEffect(() => {
    if (!active || inspectId === null) {
      setInspected(null);
      return;
    }
    let live = true;
    const read = (): void => {
      client.query({ name: 'detail', id: inspectId }).then(
        (d) => { if (live) setInspected(d); },
        () => { if (live) setInspected(null); },
      );
    };
    read();
    const timer = setInterval(read, BELIEFS_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active, client, inspectId]);

  const note = (text: string): void => {
    setPersonNotes((prev) => [{ key: ++lineSeq.current, text }, ...prev].slice(0, PERSON_NOTES_MAX));
  };

  useEffect(
    () =>
      client.onPersonAnswer((a) => {
        if (!a.accepted) note(`the run did not take “${a.command}”: ${a.reason ?? 'no reason given'}`);
      }),
    [client],
  );

  useEffect(
    () =>
      client.onWorld((w) => {
        seen.current.clear();
        names.current.clear();
        setTranscript([]);
        resources.current = w.resources;
        animalKinds.current = [];
        animals.current = [];
        carried.current.clear();
        setCarriedVersion((v) => v + 1);
        structures.current = [];
        stocks.current.clear();
        // A new run starts on natural ground; the view is rebuilt unedited only if it was drawing edits.
        if (groundCells.current.size > 0) viewRef.current?.setGround([], true);
        groundCells.current.clear();
        setGroundGrid(w.ground);
        personRef.current = null;
        personKey.current = '';
        setPerson(null);
        setPersonNotes([]);
        setInspectId(null);
        setSayTo(null);
        setMindNote(null);
        setUnknown(w.unknown ?? null);
        setDiscovery(null);
        viewRef.current?.setPerson(null);
        viewRef.current?.setStructures([]);
        viewRef.current?.setResources(w.resources);
        setCounts({ alive: 0, drawn: 0, seen: 0, day: 0, nodes: w.resources.count, animals: 0, animalsTotal: 0 });
      }),
    [client],
  );

  // Frame buffers go back to the worker after the listeners return, so read synchronously.
  useEffect(
    () =>
      client.onFrame((f) => {
        tickRef.current = f.tick;
        if (f.groundAll || f.ground.length > 0) {
          const changed = mergeGround(groundCells.current, f.ground, f.groundAll);
          if (changed.length > 0) viewRef.current?.setGround(changed);
        }
        for (const n of f.names) names.current.set(n.id, n.name);
        for (const u of f.inventories) carried.current.set(u.id, { items: u.items, day: f.day });
        if (f.inventories.length > 0) setCarriedVersion((v) => v + 1);
        if (f.structures.length > 0) {
          structures.current = structures.current.concat(f.structures.map((s) => ({ id: s.id, kind: s.kind, x: s.x, y: s.y })));
          viewRef.current?.setStructures(structures.current);
        }
        daylight.current = f.daylight;
        viewRef.current?.setDaylight(f.daylight);
        if (f.nodeStock.length > 0) {
          for (const u of f.nodeStock) stocks.current.set(u.id, u.stock);
          viewRef.current?.setNodeStock(f.nodeStock);
        }
        personRef.current = f.person;
        viewRef.current?.setPerson(f.person && { x: f.person.x, y: f.person.y, alive: f.person.alive });
        const pk = f.person ? JSON.stringify({ ...f.person, x: Math.round(f.person.x * 10), y: Math.round(f.person.y * 10) }) : '';
        if (pk !== personKey.current) {
          personKey.current = pk;
          setPerson(f.person);
        }
        for (const e of f.personEvents) {
          const who = e.otherId === null ? null : labelOf(e.otherId, names.current.get(e.otherId));
          note(`tick ${e.tick}: ${e.byYou ? `you — ${e.text}${who ? ` (${who})` : ''}` : `${who ?? 'something'} — ${e.text}, to you`}`);
        }
        for (const s of seen.current.values()) s.alive = false;
        const a = f.arrays;
        for (let i = 0; i < f.beings; i++) {
          const id = a.ids[i]!;
          const status = statusOf(a.act[i]!, a.goal[i]!, a.cond[i]!);
          const moving = movingFor(a.act[i]!);
          const x = a.pos[i * 2]!;
          const y = a.pos[i * 2 + 1]!;
          const s = seen.current.get(id);
          if (s) {
            s.x = x;
            s.y = y;
            s.alive = true;
            s.status = status;
            s.moving = moving;
          } else seen.current.set(id, { id, x, y, alive: true, status, moving });
        }
        if (f.animalKinds.length) animalKinds.current = animalKinds.current.concat(f.animalKinds);
        const wild: VoxelAnimal[] = [];
        for (let i = 0; i < f.wildlife; i++) {
          const code = a.wildKind[i]!;
          const kind = code === KIND_UNKNOWN ? 'unknown' : animalKinds.current[code] ?? 'unknown';
          wild.push({ id: a.wildIds[i]!, kind, x: a.wildPos[i * 2]!, y: a.wildPos[i * 2 + 1]! });
        }
        animals.current = wild;
        if (f.speech.length > 0) {
          const view = viewRef.current;
          const lines: TranscriptLine[] = [];
          for (const s of f.speech) {
            if (s.text !== null) view?.say(s.byPersonBody ? 'person' : s.speaker, s.text);
            lines.push(transcriptLine(++lineSeq.current, s, f.person !== null));
          }
          lines.reverse();
          setTranscript((prev) => lines.concat(prev).slice(0, TRANSCRIPT_MAX));
        }
        const next = {
          alive: f.beingsAlive, drawn: f.beings, seen: seen.current.size, day: f.day,
          nodes: resources.current?.count ?? 0, animals: f.wildlife, animalsTotal: f.wildlifeTotal,
        };
        setCounts((prev) =>
          (Object.keys(next) as Array<keyof typeof next>).every((k) => prev[k] === next[k]) ? prev : next);
      }),
    [client],
  );

  // Build the Gahalla view the first time the tab is opened. Deferred a beat so
  // the "building" line paints before the (synchronous) terrain build.
  useEffect(() => {
    if (!active || viewRef.current || failure || !createLabVoxelView) return;
    const create = createLabVoxelView;
    const timer = setTimeout(() => {
      const canvas = canvasRef.current;
      const labels = labelsRef.current;
      if (!canvas || !labels || viewRef.current) return;
      try {
        const view = create(canvas, labels);
        view.setGround([...groundCells.current.values()]);
        view.setDaylight(daylight.current);
        view.setStructures(structures.current);
        if (resources.current) view.setResources(resources.current);
        view.setNodeStock([...stocks.current].map(([id, stock]) => ({ id, stock })));
        const p = personRef.current;
        view.setPerson(p && { x: p.x, y: p.y, alive: p.alive });
        viewRef.current = view;
        setInfo(view.info);
      } catch (e) {
        setFailure(e instanceof Error ? e.message : String(e));
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [active, failure]);

  useEffect(() => () => {
    viewRef.current?.dispose();
    viewRef.current = null;
  }, []);

  // Draw only while this tab is showing, at the same capped rate as the World tab.
  useEffect(() => {
    if (!active || !info) return;
    let raf = 0;
    let last = Number.NEGATIVE_INFINITY;
    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop);
      const view = viewRef.current;
      if (!view) return;
      const tick = nextFrameAt(now, last, targetFps({
        visible: document.visibilityState === 'visible',
        focused: document.hasFocus(),
        running: runningRef.current,
        interacting: inWorldRef.current, // walking needs smooth frames even while the run is paused
      }));
      if (tick === null) return;
      last = tick;
      const list: VoxelBeing[] = [];
      for (const s of seen.current.values()) {
        list.push({ id: s.id, label: labelOf(s.id, names.current.get(s.id)), x: s.x, y: s.y, alive: s.alive, status: s.status, moving: s.moving });
      }
      view.setBeings(list);
      view.setAnimals(animals.current);
      view.render();
      setFollowed(view.followId);
      const st = view.state;
      const key = captionKey(st);
      if (key !== vstateKey.current) {
        vstateKey.current = key;
        inWorldRef.current = st.person !== null;
        setVstate(st);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, info]);

  // With a body in the run, clicks ask the run: a resource node → Gather, a block → Dig (left) or Place (right). The run decides.
  const placeKindRef = useRef(placeKind);
  useEffect(() => { placeKindRef.current = placeKind; }, [placeKind]);
  useEffect(() => {
    const view = viewRef.current;
    if (!info || !view) return;
    const offNodes = view.onNodeClick((id) => client.commandPerson({ kind: 'Gather', targetId: id }));
    const offBlocks = view.onBlockClick((c) =>
      client.commandPerson(c.action === 'dig' ? { kind: 'Dig', x: c.x, y: c.y } : { kind: 'Place', x: c.x, y: c.y, objectKind: placeKindRef.current }));
    return () => {
      offNodes();
      offBlocks();
    };
  }, [info, client]);

  // Esc leaves the run (or, observing, stops following); Q / E turn the camera; W A S D send the body MoveTo acts — while this tab is showing.
  useEffect(() => {
    if (!active) return;
    const keys = held.current;
    let walking = false;
    /** Aim the body MOVE_AHEAD_M ahead along the keys held; with none held after walking, stop it (Idle). */
    const sendMove = (): void => {
      const m = moveFrom(keys);
      const target = viewRef.current?.moveTarget(m.forward, m.right, MOVE_AHEAD_M) ?? null;
      if (target) {
        client.commandPerson({ kind: 'MoveTo', x: target.x, y: target.y });
        walking = true;
      } else if (walking && m.forward === 0 && m.right === 0) {
        client.commandPerson({ kind: 'Idle', durationTicks: 1 });
        walking = false;
      }
    };
    // Held keys re-aim the body as the camera and the body move; only while the run runs (paused, nothing moves anyway).
    const timer = setInterval(() => {
      if (runningRef.current && keys.size > 0) sendMove();
    }, MOVE_RESEND_MS);
    const onKey = (e: KeyboardEvent): void => {
      const view = viewRef.current;
      if (e.key === 'Escape') {
        if (personRef.current) client.leave();
        else view?.setFollow(null);
      }
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = e.key.toLowerCase();
      if (key === 'q') view?.rotateCamera(TURN_STEP);
      else if (key === 'e') view?.rotateCamera(-TURN_STEP);
      else if ('wasd'.includes(key) && key.length === 1 && !keys.has(key)) {
        keys.add(key);
        sendMove();
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (keys.delete(e.key.toLowerCase())) sendMove();
    };
    const release = (): void => {
      keys.clear();
      sendMove();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
      release();
    };
  }, [active, client]);

  let caption: React.ReactNode;
  if (!createLabVoxelView) {
    caption = (
      <p className="vwarn">
        Gahalla engine checkout not found beside this repo. Put <code>GahallaGameEngine</code> next to the
        <code> YggdrasilLab</code> folder (or set <code>GAHALLA_CHECKOUT</code>) and rebuild the lab.
      </p>
    );
  } else if (failure) {
    caption = <p className="vwarn">The Gahalla view failed to start: {failure}</p>;
  } else if (!info) {
    caption = <p>Building the Gahalla voxel terrain…</p>;
  } else {
    const st = vstate;
    const view = viewRef.current;
    const ground = st?.mode !== 'overview';
    const p = person;
    // Addressed only to someone who can see the body now; anyone else falls back to everyone in earshot.
    const hearersNow = person?.seenBy ?? [];
    const addressee = sayTo !== null && hearersNow.some((h) => h.id === sayTo) ? sayTo : null;
    const sayNow = (): void => {
      if (!personRef.current || sayText.trim() === '') return;
      client.commandPerson(addressee === null ? { kind: 'Speak', text: sayText } : { kind: 'Speak', text: sayText, targetId: addressee });
      setSayText('');
    };
    const enter = (): void => {
      view?.setViewMode('ground');
      const subject = view?.state.subject;
      const near = (typeof subject === 'number' ? seen.current.get(subject) : undefined) ?? [...seen.current.values()].find((s) => s.alive);
      const w = view?.state.window;
      client.enter(
        near ? near.x + ENTER_BESIDE_M : w ? w.x0 + w.span / 2 : WORLD / 2,
        near ? near.y : w ? w.y0 + w.span / 2 : WORLD / 2,
      );
    };
    const nameOf = (id: number): string => labelOf(id, names.current.get(id));
    const living = [...seen.current.values()].filter((s) => s.alive).map((s) => s.id).sort((a, b) => a - b);
    const carriedIds = living.length <= CARRIED_ALL_MAX ? living : followed !== null && living.includes(followed) ? [followed] : [];
    const carriedLine = (id: number): React.ReactNode => {
      const c = carried.current.get(id);
      return (
        <li key={id}>
          <b>{nameOf(id)}</b>: {!c ? 'not reported yet' : itemsText(c.items)}
          {c && <span className="t"> (as of day {c.day})</span>}
        </li>
      );
    };
    // The person's things: the run's own inventory for its body, sent the same way as a being's.
    const mine = p ? carried.current.get(p.id) : undefined;
    const myKinds = mine ? Object.keys(mine.items) : [];
    // The nearest living being by drawn position is offered to give to; whether it is in range is the run's to say.
    const nearest = p
      ? living.map((id) => ({ id, d: Math.hypot(seen.current.get(id)!.x - p.x, seen.current.get(id)!.y - p.y) })).sort((a, b) => a.d - b.d)[0]
      : undefined;
    const walkAt = (mult: number): number => BEING_WALK_M_PER_TICK * TICKS_PER_SECOND_AT_1X * mult;
    caption = (
      <>
        <p>
          <button disabled={ground} onClick={() => view?.setViewMode('ground')}>Ground (true scale)</button>{' '}
          <button disabled={!ground} onClick={() => view?.setViewMode('overview')}>Whole world (overview, squeezed)</button>{' '}
          {p
            ? <button onClick={() => client.leave()}>Leave the run (Esc)</button>
            : <button onClick={enter}>Enter the world</button>}
          {' '}· <b>{counts.alive}</b> alive of {counts.seen} seen
          {counts.alive > counts.drawn && <span className="vwarn"> · only {counts.drawn} of them in this frame — the rest were dropped</span>}
          {' '}· day {counts.day}
          {counts.animalsTotal > counts.animals && <span className="vwarn"> · the run sent {counts.animals} of {counts.animalsTotal} animals — the rest were dropped</span>}
          {st && (
            <>
              {' '}· in view: <b>{st.beings.inView}</b> of {st.beings.total} beings, <b>{st.nodes.inView}</b> of {st.nodes.total} resource
              nodes, <b>{st.animals.inView}</b> of {st.animals.total} animals
            </>
          )}
          {' '}· terrain <code>{info.terrainId}</code>
          {st && <> · structures in view: <b>{st.structures.inView}</b> of {st.structures.total} · light {st.daylight.toFixed(2)} (1 day, 0 night)</>}
        </p>
        {p && (
          <div className="vcarried">
            <b>You — a body in the run</b> (entity #{p.id}{p.alive ? '' : ', dead'}) at ({p.x.toFixed(1)}, {p.y.toFixed(1)})
            {' '}<button onClick={() => setInspectId(p.id)}>Inspect your body</button>
            {' '}· {p.doing ? <>doing: <b>{p.doing}</b></> : 'doing nothing'}
            {' '}· needs, the run&apos;s own pressures (0 satisfied, 100 desperate): hunger <b>{p.hunger}</b>, rest {p.rest},
            safety {p.safety}, company {p.social} · health <b>{p.health}</b>{p.sick && <b> · sick</b>}
            <br />
            <b>You carry</b> (the run&apos;s own inventory for your body): {!mine ? 'not reported yet' : itemsText(mine.items)}
            {p.alive && myKinds.map((kind) => (
              <span key={kind}>
                {' '}<button onClick={() => client.commandPerson({ kind: 'Eat', objectKind: kind })}>Eat 1 {kind}</button>
                {nearest && (
                  <button onClick={() => client.commandPerson({ kind: 'Give', targetId: nearest.id, objectKind: kind })}>
                    Give 1 {kind} to {nameOf(nearest.id)} ({nearest.d.toFixed(1)} m)
                  </button>
                )}
              </span>
            ))}
            {myKinds.length > 0 && <span className="vnote"> — the run hands an item only to a body within {CLASSIC_SCALE.giveRange} m; eating anything is allowed; what it does is the run&apos;s to say</span>}
            <br />
            <b>Seen by</b> (the beings whose perception includes your body now — the run&apos;s answer):{' '}
            {p.seenBy.length === 0 ? 'no one' : p.seenBy.map((h) => `${nameOf(h.id)} at ${h.distance.toFixed(1)} m`).join(', ')}
            {p.seenByTotal > p.seenBy.length && <> and {p.seenByTotal - p.seenBy.length} more</>}
            <br />
            <b>The run says</b> (your acts and what was done to you, newest first):{' '}
            {personNotes.length === 0 ? 'nothing yet' : <ol>{personNotes.map((n) => <li key={n.key}>{n.text}</li>)}</ol>}
          </div>
        )}
        <div className="vcarried">
          <b>What the beings carry</b> (the run&apos;s own inventories, sent by the run when they change):{' '}
          {carriedIds.length > 0
            ? <ul>{carriedIds.map(carriedLine)}</ul>
            : living.length === 0
              ? 'no one alive.'
              : <>more than {CARRIED_ALL_MAX} beings are alive — click a label to follow one and see what it carries.</>}
        </div>
        {st && ground && (
          <p>
            <b>Ground view</b>, 1 run unit = 1 m: the run&apos;s plane from ({st.window.x0}, {st.window.y0}) to (
            {st.window.x0 + st.window.span}, {st.window.y0 + st.window.span}), {st.window.span} m across, centred on{' '}
            {st.subject === 'person' ? <b>your body</b> : st.subject === null ? 'nobody (no one alive)' : <b>#{st.subject}</b>}; it is
            rebuilt around that subject when it comes within {st.marginM} m of an edge (rebuilt {st.windowBuilds}×
            {st.lastWindowBuildMs !== null && <>, last took {Math.round(st.lastWindowBuildMs)} ms</>}). Nothing outside it is drawn.
            {' '}{p
              ? <>W A S D send your body a MoveTo {MOVE_AHEAD_M} m ahead of it, relative to the camera (re-aimed every {MOVE_RESEND_MS / 1000} s while held; letting go sends Idle) · left-click a tree, bush, rock or marker to gather from it · left-click a block to ask the run to Dig there · right-click to ask it to Place one {placeKind} on the column in front of the face · Q / E turn · scroll zooms</>
              : <>{followed === null ? 'Click a label to centre on that being' : <>Following <b>#{followed}</b> — click its label again or press Esc to go back to the first living being</>} · scroll zooms · Q / E turn · clicks only look · <b>Enter the world</b> to put a body for you into the run</>}
          </p>
        )}
        {st && !ground && (
          <p>
            <b>Whole-world overview</b>: the run&apos;s {WORLD}-unit plane squeezed onto {(st.window.span * st.metresPerUnit).toFixed(0)} m at{' '}
            <b>{st.metresPerUnit.toFixed(3)} m/unit</b>, bodies and trees near life size — look only: clicks do nothing here, the run&apos;s
            ground edits are not drawn on it (it shows the natural ground) and the walk keys do nothing. {followed === null ? 'Click a label to follow that being close up' : <>Following <b>#{followed}</b> — click its label again or press Esc to see everyone</>} · scroll zooms · Q / E turn.
          </p>
        )}
        <p>
          <b>Your speed is the run&apos;s.</b> Your body walks exactly like a being: {BEING_WALK_M_PER_TICK} m per run tick on the run&apos;s own
          clock, which the lab shows as {walkAt(1).toFixed(2)} m/s at 1×, {walkAt(30).toFixed(1)} m/s at 30×, and not at all while the run is
          paused. At 1× that is very slow; raise the run&apos;s speed to cover ground.
        </p>
        <p>
          <input
            className="vsay"
            type="text"
            value={sayText}
            maxLength={UTTERANCE_TEXT_MAX}
            disabled={!p?.alive}
            placeholder={p?.alive ? 'Say something; your body says it where it stands (Enter)' : 'Enter the world to speak'}
            onChange={(e) => setSayText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') sayNow();
            }}
          />{' '}
          <select
            className="vsayto"
            aria-label="Say it to"
            disabled={!p?.alive}
            value={addressee === null ? '' : String(addressee)}
            onChange={(e) => setSayTo(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">to everyone in earshot</option>
            {hearersNow.map((h) => <option key={h.id} value={h.id}>to {nameOf(h.id)} ({h.distance.toFixed(1)} m)</option>)}
          </select>{' '}
          <button disabled={!p?.alive || sayText.trim() === ''} onClick={sayNow}>Say</button>
          {' '}· a Speak act of your body: heard by every being within the run&apos;s hearing radius of it, <b>{hearingRadius(tickRef.current)} m</b> now
          ({CLASSIC_SCALE.perceptionDay} m by day, {CLASSIC_SCALE.perceptionNight} m by night). Said to one being, everyone in earshot still
          hears it, but only that being remembers it as said to it; the others remember it as overheard. The list offers the beings that
          can see your body now.
        </p>
        {unknown && (
          <UnknownMaterialsSection
            materials={unknown.materials}
            report={discovery}
            reveal={reveal}
            onReveal={setReveal}
            inView={(source) => nodesInWindow(resources.current, source, st?.window ?? null)}
            nameOf={nameOf}
          />
        )}
        <MindsSection
          rows={minds.rows}
          mult={minds.mult}
          control={modelControl({ hasKey, runHasModel: minds.runHasModel, calls })}
          calls={calls}
          note={mindNote}
          nameOf={nameOf}
          inspectId={inspectId}
          onInspect={setInspectId}
          onModel={(id) => client.useModelMind(id)}
        />
        {inspectId !== null && (
          <div className="vcarried">
            <b>Inspecting {p && inspectId === p.id ? 'your body' : nameOf(inspectId)}</b>{' '}
            <button onClick={() => setInspectId(null)}>Close</button>
            <InspectionPanel client={client} id={inspectId} nameOf={nameOf} />
            {p && inspectId === p.id
              ? null
              : (
                <>
                  <b>What {nameOf(inspectId)} holds</b> (read from the run every {BELIEFS_POLL_MS / 1000} s)
                  {inspected ? <BeliefLists detail={inspected} nameOf={nameOf} /> : <p className="vnote">not answered yet (or it is no longer in the run)</p>}
                </>
              )}
          </div>
        )}
        <div className="vtranscript">
          {transcript.length === 0
            ? <p className="vnote">Nothing said yet in this run (since this tab started listening).</p>
            : (
              <ol>
                {transcript.map((l) => {
                  const youHeard = l.hearers.some((h) => h.person);
                  const mine = l.speaker === 'person' || l.byYourBody;
                  return (
                    <li key={l.key}>
                      <span className="t">day {Math.floor(l.tick / TICKS_PER_DAY) + 1} · tick {l.tick}</span>{' '}
                      <b>{l.speaker === 'person' ? 'you (outside the run)' : l.byYourBody ? 'you (your body)' : nameOf(l.speaker)}</b> <i>({l.speechAct})</i>: {wordsOf(l)}{' '}
                      — {l.hearers.length === 0
                        ? <b>heard by no one</b>
                        : <>heard by {l.hearers.map((h) => `${h.person ? 'your body' : nameOf(h.id)} at ${h.distance.toFixed(1)} m`).join(', ')}
                          {l.hearersTotal > l.hearers.length && <> and {l.hearersTotal - l.hearers.length} more</>}</>}
                      {!mine && !l.personIn && <> · you had no body in the run</>}
                      {!mine && l.personIn && !youHeard && l.hearersTotal === l.hearers.length && <> · your body was out of earshot</>}
                    </li>
                  );
                })}
              </ol>
            )}
        </div>
        <p>
          <b>The ground is the run&apos;s.</b> Blocks are <b>{info.blockM} m</b> cubes (the engine&apos;s voxel size)
          {groundGrid
            ? <>; the run&apos;s ground cells are {groundGrid.cellSize} m across and its blocks {groundGrid.blockHeight} m high
              {Math.abs(groundGrid.cellSize - info.blockM) > 1e-9 && <span className="vwarn"> — not the size of the blocks drawn here, so the run&apos;s edits are not drawn</span>}</>
            : <span className="vwarn">; this run has no shared ground</span>}
          {' '}· cells the run has dug or built on, drawn in the ground view: <b>{st?.groundCells ?? 0}</b>.
          {' '}{p
            ? <>Left-click a block: your body&apos;s Dig at that column; right-click: its Place on the column in front of the face. The run takes
              the top block of the column (a block someone placed comes back as what it was made of; natural ground yields exactly what Dig has
              always yielded — clay when your body is near water, stone otherwise) and answers under &ldquo;The run says&rdquo;; reach is
              the run&apos;s, {CLASSIC_SCALE.interactRange} m from your body, for you and the beings alike.</>
            : <>Without a body in the run, clicks only look.</>}
        </p>
        <p className="vnote">
          <b>What is real now:</b> Enter the world puts a body for you into the run itself, beside the being the view is on: an entity
          with the same kind of body every being has (made by the same constructor, with middle traits), without a mind, and not counted in
          the population or any report. The run is the authority — this picture only draws your body where the run puts it. The beings can
          see you: their perception lists your body like any other (&ldquo;Seen by&rdquo; above is the run&apos;s own answer), and they hear
          your Say through the same speech path as each other&apos;s. Hunger, rest, sickness, cold and night, health, walking speed, reach,
          predators and death apply to you exactly as to a being; the needs shown are the run&apos;s numbers, and a body at hunger 100 loses
          health and can die. You gather from the same resource nodes into the same kind of inventory: one unit per gather, the node loses
          one, and a node the run reports empty is drawn as a low brown stump block (the beings see it at stock 0 too). Items can be handed
          either way: Give moves one unit to a body within {CLASSIC_SCALE.giveRange} m, and a being&apos;s Give can reach you. Every enter,
          leave and act is written to the run&apos;s ledger with its tick, so the seed plus that ledger replays the run. When the run refuses
          an act (too far, carry none, nothing left) its body says so, listed under &ldquo;The run says&rdquo;.
        </p>
        <p className="vnote">
          <b>One ground, owned by the run.</b> The run keeps one sparse record of the ground: per cell, how many blocks were dug out
          (at most {GROUND_MAX_DEPTH}) and the stack of blocks placed on it (at most {GROUND_MAX_HEIGHT} above the natural ground), each
          with its material. Your body and the beings change it through the same two acts, Dig and Place, under the same reach
          ({CLASSIC_SCALE.interactRange} m). Place takes one stone, clay or wood the body carries and is refused with none, out of reach,
          at the height limit, or on a cell a living body stands in. This picture only draws that record — a dug cell is a missing block, a
          placed block is drawn as stone, clay or wood — and keeps it right when the ground window moves. A dig, a place and a node taken
          to its last unit are events at a place: beings within sight remember them (attributed to whoever did it) through the same
          memory path as everything else, and a being&apos;s view and a model mind&apos;s prompt carry one line counting the changed ground
          within its sight.
        </p>
        {LAB_GROUND_MOVEMENT ? (
          <p className="vnote">
            <b>How bodies move.</b> Your body and every being&apos;s walk by one rule in the run, for going somewhere, following and
            fleeing alike. A step is refused past the world&apos;s wall, onto ground more than {CLIMB_LIMIT_BLOCKS} blocks higher or
            more than {DROP_LIMIT_BLOCKS} blocks lower than the cell the body stands in (so a pit or a wall must be{' '}
            {CLIMB_LIMIT_BLOCKS + 1} blocks to hold a body), or to within {BODY_SPACING} m of another living body (two bodies that
            already overlap may step apart). Heights are compared in whole blocks: the natural height at a cell&apos;s middle rounded
            down to blocks, plus the blocks dug out of and placed on that cell. Deep water stops a walk at the shore, as it always did.
            When a step is refused for height or a body, the body tries, in a fixed order, 45° left, 45° right, 90° left and 90° right
            of its way and takes the first that is allowed; when its straight way has been refused {BLOCKED_TICKS_LIMIT} ticks in a
            row the run refuses the act (&ldquo;blocked&rdquo;) and the body, or its mind, chooses again. There is no pathfinding: a
            body gets round only short obstacles (about three blocks wide when it meets them head-on) and gives up at longer ones.
          </p>
        ) : (
          <p className="vnote">
            <b>How bodies move.</b> In this build the run&apos;s walking ignores the ground&apos;s shape and other bodies: a body walks
            straight at its target, stopping only at deep water and the world&apos;s wall.
          </p>
        )}
        <p className="vnote">
          <b>What is not yet:</b> structures (huts, caches), trees and other resource nodes, and animals do not stop a body, so a body
          can be drawn walking through a hut or a tree; a step on the diagonal can pass between two blocked cells that touch only at a
          corner; the animals move by their own rule, which ignores the ground&apos;s shape and the bodies. The built-in policy digs only in the one case it already had (practising a craft it knows, when a material
          it lacks has no node in sight; it digs where it stands) and never places a block; whether any being dug in this run is the run&apos;s to show, not this caption&apos;s. The
          whole-world overview shows the natural ground, not the edits. The built-in policy does not react to you in words: built-in
          beings ignore what they hear and say only canned lines (an <i>inform</i> greeting from five fixed phrases, and
          <i> share-knowledge</i> filled into a template from a rule they hold), and the transcript marks every such line. Only a being
          switched to the language model (under &ldquo;Minds&rdquo;) answers in words of its own. A built-in being may still act on your body as on any other
          body near it. Resource nodes that sprouted after the world was built are not drawn. The beings&apos; inventories are read once per
          frame, so something gathered and used between two frames at high speed never shows here. Structures are drawn with this
          view&apos;s shapes at the run&apos;s point; the light follows the run&apos;s day and night, the sun does not move. Your body is the
          engine&apos;s default avatar on the taller adult figure (the beings&apos; block figures come from their ids) — cosmetic, as theirs are.
        </p>
        <p className="vnote">
          <b>What is the run&apos;s own, at ground scale:</b> distances, positions and heights are the run&apos;s, 1 m per run metre: the
          spacing of trees, bushes and rocks, how far apart bodies stand, how far they walk. The terrain is the run&apos;s geography (sampled
          every 1.5 m): water where the run says water; coast sand, wetland clay, mountains stone, forest, plains and hills grass. Drawn
          heights are the run&apos;s plus 1.5 m of ground the engine keeps under its lowest point; near the run&apos;s own steps (lake edges,
          river banks) a block can be off by more than one block. The animals are the run&apos;s wildlife, facing the way they last moved.
          A coloured block is a resource kind with no fitting model. The river is a thin sheet: the run gives it no depth.
        </p>
      </>
    );
  }

  return (
    <div className="stage voxelstage" style={{ display: active ? 'flex' : 'none' }}>
      <div className="voxelcanvas">
        <canvas ref={canvasRef} className="world3d" />
        <div ref={labelsRef} className="voxel-labels" />
      </div>
      {info && person && (
        <div className="vinventory">
          <span>Right-click places (from what your body carries in the run):</span>
          {PLACEABLE.map((kind) => (
            <button key={kind} aria-pressed={placeKind === kind} onClick={() => setPlaceKind(kind)}>
              {kind} {carried.current.get(person.id)?.items[kind] ?? 0}
            </button>
          ))}
          <span className="vnote">with none carried, the run refuses the Place and says so</span>
        </div>
      )}
      <div className="voxelcaption">{caption}</div>
    </div>
  );
}
