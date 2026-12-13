import React, { useEffect, useRef, useState } from 'react';
import { createLabVoxelView } from '@gahalla/lab-voxel-view';
import { CLASSIC_SCALE, TICKS_PER_DAY, UTTERANCE_TEXT_MAX, WORLD, isNight } from '@yggdrasil/engine';
import type { SimClient } from '../sim/client.js';
import { GOAL_NONE, KIND_UNKNOWN, goalWord, type SpeechEvent, type SpeechHearer } from '../sim/protocol.js';
import { conditionWord, displayName, movingFor, nextFrameAt, readableActivity, targetFps } from '../beings.js';
import type {
  VoxelAnimal,
  VoxelBeing,
  VoxelBlockEdit,
  VoxelHeld,
  VoxelResources,
  VoxelStructure,
  VoxelViewHandle,
  VoxelViewState,
} from './seam.js';

/** How far one Q / E press turns the camera. */
const TURN_STEP = Math.PI / 12;
/** Edits listed in the caption, newest first. */
const RECENT_EDITS = 5;
/** Run ticks per real second at 1× (one sim-day of 2400 ticks per 2 real hours, `sim/host.ts`). */
const TICKS_PER_SECOND_AT_1X = 2400 / 7200;
/** A being's walk in the run, metres per run tick (the lab runs the classic scale). */
const BEING_WALK_M_PER_TICK = CLASSIC_SCALE.moveSpeed;
/** Utterances kept in the transcript, newest first. */
const TRANSCRIPT_MAX = 30;
/** Up to this many living beings, the tab lists what every one carries; above it, only the followed being's. */
const CARRIED_ALL_MAX = 8;

/** The run's hearing radius at a tick (its perception radius, classic scale), metres. */
function hearingRadius(tick: number): number {
  return isNight(tick) ? CLASSIC_SCALE.perceptionNight : CLASSIC_SCALE.perceptionDay;
}

/** One utterance as the transcript shows it. */
interface TranscriptLine {
  key: number;
  tick: number;
  speaker: number | 'person';
  speechAct: string;
  text: string | null;
  hearers: readonly SpeechHearer[];
  hearersTotal: number;
  /** For a being's utterance: where the person's body stood relative to the same hearing radius (worked out here, not by the run). */
  you: { distance: number; radius: number } | 'absent' | null;
}

function transcriptLine(key: number, s: SpeechEvent, person: { x: number; y: number } | null): TranscriptLine {
  const radius = hearingRadius(s.tick);
  const you = s.speaker === 'person' ? null : person ? { distance: Math.hypot(person.x - s.x, person.y - s.y), radius } : 'absent';
  return { key, tick: s.tick, speaker: s.speaker, speechAct: s.speechAct, text: s.text, hearers: s.hearers, hearersTotal: s.hearersTotal, you };
}

/** What was said, labelled for what it is: shared rules and stories are the engine copying a store, not language. */
function wordsOf(l: TranscriptLine): React.ReactNode {
  const quoted = l.text === null ? null : <>“{l.text}”</>;
  if (l.speechAct === 'share-knowledge') {
    return <>the engine passing on a rule this being holds{quoted ? <> — words filled into a template from that rule, not language: {quoted}</> : ' (no words)'}</>;
  }
  if (l.speechAct === 'share-episode') {
    return <>the engine retelling a story this being carries{quoted ? <>: {quoted}</> : ' (no words)'}</>;
  }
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

/** -1..1 walk input from the movement keys held down; Shift runs. */
function moveFrom(keys: ReadonlySet<string>): { forward: number; right: number; fast: boolean } {
  return {
    forward: (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0),
    right: (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0),
    fast: keys.has('shift'),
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
 * The lab's own run, drawn on a Gahalla voxel world. Fed by the same sim-worker
 * frames as the World tab — no second simulation. Always mounted so it sees
 * every name update from the start of a run; the terrain is only built the
 * first time the tab is opened, and nothing is drawn while it is hidden.
 */
export function VoxelWorldTab({ client, active, running }: { client: SimClient; active: boolean; running: boolean }): React.ReactElement {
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
  const [myBlocks, setMyBlocks] = useState<{ items: readonly VoxelHeld[]; selected: number | null }>({ items: [], selected: null });
  const [info, setInfo] = useState<VoxelViewHandle['info'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [counts, setCounts] = useState({ alive: 0, drawn: 0, seen: 0, day: 0, nodes: 0, animals: 0, animalsTotal: 0 });
  const [followed, setFollowed] = useState<number | null>(null);
  const [vstate, setVstate] = useState<VoxelViewState | null>(null);
  const vstateKey = useRef('');
  const inWorldRef = useRef(false);
  const held = useRef(new Set<string>());
  const [edits, setEdits] = useState<{ count: number; recent: readonly VoxelBlockEdit[] }>({ count: 0, recent: [] });
  const [transcript, setTranscript] = useState<readonly TranscriptLine[]>([]);
  const lineSeq = useRef(0);
  const [sayText, setSayText] = useState('');

  useEffect(() => { runningRef.current = running; }, [running]);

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
        viewRef.current?.setTick(f.tick);
        for (const n of f.names) names.current.set(n.id, n.name);
        for (const u of f.inventories) carried.current.set(u.id, { items: u.items, day: f.day });
        if (f.inventories.length > 0) setCarriedVersion((v) => v + 1);
        if (f.structures.length > 0) {
          structures.current = structures.current.concat(f.structures.map((s) => ({ id: s.id, kind: s.kind, x: s.x, y: s.y })));
          viewRef.current?.setStructures(structures.current);
        }
        daylight.current = f.daylight;
        viewRef.current?.setDaylight(f.daylight);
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
          const person = view?.state.person ?? null;
          const lines: TranscriptLine[] = [];
          for (const s of f.speech) {
            if (s.text !== null) view?.say(s.speaker, s.text);
            lines.push(transcriptLine(++lineSeq.current, s, person));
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
        view.setTick(tickRef.current);
        view.setDaylight(daylight.current);
        view.setStructures(structures.current);
        if (resources.current) view.setResources(resources.current);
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

  // The caption's edit record, refreshed by the view after every edit and reset.
  useEffect(() => {
    const view = viewRef.current;
    if (!info || !view) return;
    const update = (): void => {
      const log = view.editLog();
      setEdits({ count: log.length, recent: log.slice(-RECENT_EDITS).reverse() });
      setMyBlocks({ items: view.inventory(), selected: view.selectedMaterial });
    };
    update();
    return view.onEditsChanged(update);
  }, [info]);

  // Esc leaves the world (or, observing, stops following); Q / E turn the camera; W A S D walk the person — while this tab is showing.
  useEffect(() => {
    if (!active) return;
    const keys = held.current;
    const sendMove = (): void => {
      const m = moveFrom(keys);
      viewRef.current?.setMoveInput(m.forward, m.right, m.fast);
    };
    const onKey = (e: KeyboardEvent): void => {
      const view = viewRef.current;
      if (e.key === 'Escape') {
        if (view?.inWorld) view.leaveWorld();
        else view?.setFollow(null);
      }
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = e.key.toLowerCase();
      if (key === 'shift') {
        keys.add(key);
        sendMove();
      } else if (key === 'q') view?.rotateCamera(TURN_STEP);
      else if (key === 'e') view?.rotateCamera(-TURN_STEP);
      else if ('wasd'.includes(key) && key.length === 1) {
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
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
      release();
    };
  }, [active]);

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
    const walk = st?.walkMPerS ?? 0;
    const run = st?.runMPerS ?? 0;
    const sayNow = (): void => {
      const p = viewRef.current?.state.person;
      if (!p || sayText.trim() === '') return;
      client.say(sayText, p.x, p.y);
      setSayText('');
    };
    const nameOf = (id: number): string => labelOf(id, names.current.get(id));
    const living = [...seen.current.values()].filter((s) => s.alive).map((s) => s.id).sort((a, b) => a - b);
    const carriedIds = living.length <= CARRIED_ALL_MAX ? living : followed !== null && living.includes(followed) ? [followed] : [];
    const carriedLine = (id: number): React.ReactNode => {
      const c = carried.current.get(id);
      const items = c ? Object.entries(c.items) : [];
      return (
        <li key={id}>
          <b>{nameOf(id)}</b>:{' '}
          {!c ? 'not reported yet' : items.length === 0 ? 'carries nothing' : items.map(([kind, n]) => `${kind} ${n}`).join(', ')}
          {c && <span className="t"> (as of day {c.day})</span>}
        </li>
      );
    };
    caption = (
      <>
        <p>
          <button disabled={ground} onClick={() => view?.setViewMode('ground')}>Ground (true scale)</button>{' '}
          <button disabled={!ground} onClick={() => view?.setViewMode('overview')}>Whole world (overview, squeezed)</button>{' '}
          {st?.person
            ? <button onClick={() => view?.leaveWorld()}>Leave (Esc)</button>
            : <button onClick={() => view?.enterWorld()}>Enter the world</button>}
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
            {st.subject === 'person' ? <b>you</b> : st.subject === null ? 'nobody (no one alive)' : <b>#{st.subject}</b>}; it is
            rebuilt around that subject when it comes within {st.marginM} m of an edge (rebuilt {st.windowBuilds}×
            {st.lastWindowBuildMs !== null && <>, last took {Math.round(st.lastWindowBuildMs)} ms</>}). Nothing outside it is drawn.
            {' '}{st.person
              ? <>You: <b>({st.person.x.toFixed(1)}, {st.person.y.toFixed(1)})</b> in run coordinates · W A S D walk at {walk} m/s (hold Shift: {run} m/s) relative to the camera · Q / E turn · scroll zooms · you can break or place only blocks within <b>{st.reachM} m</b> of your eyes (the white outline shows one in reach)</>
              : <>{followed === null ? 'Click a label to centre on that being' : <>Following <b>#{followed}</b> — click its label again or press Esc to go back to the first living being</>} · scroll zooms · Q / E turn · <b>Enter the world</b> to walk in it</>}
          </p>
        )}
        {st && !ground && (
          <p>
            <b>Whole-world overview</b>: the run&apos;s {WORLD}-unit plane squeezed onto {(st.window.span * st.metresPerUnit).toFixed(0)} m at{' '}
            <b>{st.metresPerUnit.toFixed(3)} m/unit</b>, bodies and trees near life size — look only: clicks do nothing here and
            block edits are not drawn on it. {followed === null ? 'Click a label to follow that being close up' : <>Following <b>#{followed}</b> — click its label again or press Esc to see everyone</>} · scroll zooms · Q / E turn.
          </p>
        )}
        <p>
          <input
            className="vsay"
            type="text"
            value={sayText}
            maxLength={UTTERANCE_TEXT_MAX}
            disabled={!st?.person}
            placeholder={st?.person ? 'Say something, Enter sends it from where you stand' : 'Enter the world to speak'}
            onChange={(e) => setSayText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') sayNow();
            }}
          />{' '}
          <button disabled={!st?.person || sayText.trim() === ''} onClick={sayNow}>Say</button>
          {' '}· heard by every being within the run&apos;s hearing radius of you, <b>{hearingRadius(tickRef.current)} m</b> now
          ({CLASSIC_SCALE.perceptionDay} m by day, {CLASSIC_SCALE.perceptionNight} m by night)
        </p>
        <div className="vtranscript">
          {transcript.length === 0
            ? <p className="vnote">Nothing said yet in this run (since this tab started listening).</p>
            : (
              <ol>
                {transcript.map((l) => (
                  <li key={l.key}>
                    <span className="t">day {Math.floor(l.tick / TICKS_PER_DAY) + 1} · tick {l.tick}</span>{' '}
                    <b>{l.speaker === 'person' ? 'you' : nameOf(l.speaker)}</b> <i>({l.speechAct})</i>: {wordsOf(l)}{' '}
                    — {l.hearers.length === 0
                      ? <b>heard by no one</b>
                      : <>heard by {l.hearers.map((h) => `${nameOf(h.id)} at ${h.distance.toFixed(1)} m`).join(', ')}
                        {l.hearersTotal > l.hearers.length && <> and {l.hearersTotal - l.hearers.length} more</>}</>}
                    {l.you === 'absent' && <> · you were not in the world</>}
                    {l.you !== null && l.you !== 'absent' && (
                      <> · your body was {l.you.distance.toFixed(1)} m away, {l.you.distance <= l.you.radius ? 'inside' : 'outside'} the {l.you.radius} m hearing radius</>
                    )}
                  </li>
                ))}
              </ol>
            )}
        </div>
        <p>
          {ground
            ? <><b>Left-click</b> removes the block under the pointer (one of its material goes into your inventory below the picture), <b>right-click</b> places one of the material selected there against the face under it</>
            : <>Block edits happen in the ground view</>}
          {' '}· blocks are <b>{info.blockM} m</b> cubes (the engine&apos;s voxel size) · edits recorded: <b>{edits.count}</b>
          {edits.recent.length > 0 && (
            <>
              {' '}· latest:{' '}
              {edits.recent.map((e, i) => (
                <span key={edits.count - i}>
                  {i > 0 && '; '}tick {e.tick} {e.by} {e.action} {view?.materialName(e.material)} ({e.block.x}, {e.block.y}, {e.block.z})
                </span>
              ))}
            </>
          )}{' '}
          <button onClick={() => view?.resetWorld()}>Reset world</button>
        </p>
        <p className="vnote">
          The edit record lives in memory only: it is not saved to disk, and closing the lab or pressing Reset world (which
          rebuilds the terrain unedited) loses it. Block coordinates are in run space (block size {info.blockM} m from the plane&apos;s
          corner), so an edit stays where it was made when the ground window moves away and comes back. A tick is the lab
          run&apos;s tick when the edit was made; the record (and so your inventory) is not cleared when a new run starts. Only you can
          edit the blocks — the beings cannot.
        </p>
        <p className="vnote">
          <b>Inventories — what is real:</b> what each being carries is the run&apos;s own inventory for that being (its body&apos;s
          items and counts), sent by the worker whenever it changes and shown as of the day it last changed; nothing in it is
          made up here. Your inventory follows the edit record exactly: every record entry carries its block&apos;s material, and you
          hold one unit per block removed less one per block placed, by material, so replaying the record rebuilds it and Reset world
          empties it. You start with nothing; placing a material you have none of does nothing and records nothing. This holds with
          or without your body in the world (edits made from the camera count the same).
          The beings&apos; inventories are read once per frame the worker sends: at high speed (many run ticks per frame) something
          gathered and used up between two frames, such as wood gathered and built with at once, never shows here, though the feed lists it.
        </p>
        <p className="vnote">
          <b>Inventories — what is not:</b> the two inventories hold different things: the beings carry the run&apos;s items (berries,
          wood, stone, …), you carry Gahalla block materials (grass, dirt, sand, …), and nothing converts one into the other. You cannot
          gather from the run&apos;s trees, bushes or rocks, and you cannot give anything to a being or take anything from one. A block edit
          still changes only this picture, never the run. When a being digs in the run (its Dig action), no block is removed here.
          The light follows the run&apos;s day and night ({st ? `${st.daylight.toFixed(2)} now` : ''}); the sun does not move. A structure
          the beings built is drawn as a small block shelter, wall or box at the point the run gives it — the run gives a structure
          only a kind and a point, so its shape and size here are this view&apos;s, not the run&apos;s, and it is not part of the terrain.
        </p>
        <p className="vnote">
          <b>What is the run&apos;s own, at ground scale:</b> distances, positions and heights are the run&apos;s, 1 m per run metre:
          the spacing of trees, bushes and rocks, how far apart beings stand, how far they walk. The terrain is the run&apos;s
          geography (sampled every 1.5 m): water where the run says water; coast sand, wetland clay, mountains stone, forest, plains
          and hills grass; no snow because the run has none. Drawn heights are the run&apos;s plus 1.5 m of ground the engine keeps
          under its lowest point; near the run&apos;s own steps (lake edges, river banks) a block can be off by more than one block. Trees,
          bushes, boulders and small coloured blocks are the run&apos;s resource nodes at its positions (a coloured block is a kind with
          no fitting model). The animals are the run&apos;s wildlife, facing the way they last moved. Speeds are the run&apos;s too: a being
          walks {BEING_WALK_M_PER_TICK} m per run tick, which the lab shows as {(BEING_WALK_M_PER_TICK * TICKS_PER_SECOND_AT_1X).toFixed(2)} m/s at 1× and{' '}
          {(BEING_WALK_M_PER_TICK * TICKS_PER_SECOND_AT_1X * 30).toFixed(1)} m/s at 30×; in this view a body&apos;s walk/run animation follows how fast
          it is drawn moving, so its feet roughly match its travel (at 30× they run).
        </p>
        <p className="vnote">
          <b>What is still not true:</b> the beings&apos; minds do not know about blocks, edits or you: the run simulates on its own
          plane, and a block edit changes this picture only, never the run (a being is drawn on the top block wherever the run
          puts it, so it can stand in water or on top of a wall you built). <b>Your body is not part of the run</b>: the beings cannot
          see it, bump into it or act on it; the one way you reach them is by speaking (below). Your body walks {walk} m per real
          second ({run} with Shift), which is not tied to the run&apos;s clock: the beings cover {BEING_WALK_M_PER_TICK} m per run tick,
          so how fast they are next to you depends on the lab&apos;s speed. You cannot climb more than one block in a step; water does not stop
          you (you stand on the block top under it, as the beings are drawn). Resource stock is not drawn: a node looks the same
          full or picked bare. Water is drawn from the unedited ground; the run gives the river no depth, so it is a thin sheet.
          Each being&apos;s body is the Gahalla engine&apos;s default block figure generated from its id (cosmetic — the mind did not
          choose it); yours is the engine&apos;s default avatar on the taller adult figure, so it is the one body unlike all the beings.
        </p>
        <p className="vnote">
          <b>Talking — what is real:</b> Say puts your words into the run as an utterance at your body&apos;s position, from a speaker
          that is not a being (no being is created for it, and no being forms a relationship or a social rule about it). Who hears it is decided by the run&apos;s own perception,
          the same radius by which the beings hear each other ({CLASSIC_SCALE.perceptionDay} m by day, {CLASSIC_SCALE.perceptionNight} m
          by night); each being in earshot stores the words in its memory exactly as it stores words overheard from another being, and
          the run records your utterance in its ledger of outside interventions. So speaking is a real input to the run. A being&apos;s
          utterances are listed the same way, with who heard them and how far away. Words a being has heard (yours or another
          being&apos;s) now reach its prompt when its mind is a language model, in a section saying they were said and may be wrong —
          never as knowledge. Whether your body was inside a being&apos;s hearing radius is worked out here in the lab with the same
          radii, because your body is outside the run; the run does not know it. The words shown above a body are the run&apos;s own
          utterances, drawn for a few seconds while that body is in view.
        </p>
        <p className="vnote">
          <b>Talking — what is not:</b> no language-model mind is running here (the built-in reflex policy), no trained model exists,
          and no model was called. The reflex policy has no language: it ignores what it hears, so nobody will answer you. The only
          words reflex beings say are canned: an <i>inform</i> greeting picked from five fixed phrases (&ldquo;Hello.&rdquo;,
          &ldquo;You there — are you well?&rdquo;, …) when one seeks company, and <i>share-knowledge</i>, where the engine passes on a
          rule the being holds with its words filled into a template (&ldquo;I know that …&rdquo;). The beings can hear you but cannot
          see your body.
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
      {info && (
        <div className="vinventory">
          <span>Your blocks:</span>
          {myBlocks.items.length === 0 && myBlocks.selected === null && <span className="vnote">none yet — left-click a block in the ground view to take it</span>}
          {myBlocks.items.map((h) => (
            <button
              key={h.material}
              aria-pressed={myBlocks.selected === h.material}
              onClick={() => {
                viewRef.current?.selectMaterial(h.material);
                setMyBlocks({ items: myBlocks.items, selected: h.material });
              }}
            >
              {h.name} {h.count}
            </button>
          ))}
          {myBlocks.selected !== null && !myBlocks.items.some((h) => h.material === myBlocks.selected) && (
            <button aria-pressed disabled>{viewRef.current?.materialName(myBlocks.selected)} 0</button>
          )}
          <span className="vnote">
            {myBlocks.selected === null ? 'click one to choose what right-click places' : <>right-click places <b>{viewRef.current?.materialName(myBlocks.selected)}</b></>}
          </span>
        </div>
      )}
      <div className="voxelcaption">{caption}</div>
    </div>
  );
}
