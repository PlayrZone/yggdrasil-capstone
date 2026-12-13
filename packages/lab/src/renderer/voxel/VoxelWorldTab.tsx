import React, { useEffect, useRef, useState } from 'react';
import { createLabVoxelView } from '@gahalla/lab-voxel-view';
import { WORLD } from '@yggdrasil/engine';
import type { SimClient } from '../sim/client.js';
import { GOAL_NONE, KIND_UNKNOWN, goalWord } from '../sim/protocol.js';
import { conditionWord, displayName, movingFor, nextFrameAt, readableActivity, targetFps } from '../beings.js';
import type { VoxelAnimal, VoxelBeing, VoxelBlockEdit, VoxelResources, VoxelViewHandle } from './seam.js';

/** How far one Q / E press turns the camera. */
const TURN_STEP = Math.PI / 12;
/** Edits listed in the caption, newest first. */
const RECENT_EDITS = 5;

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
  const [info, setInfo] = useState<VoxelViewHandle['info'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [counts, setCounts] = useState({ alive: 0, drawn: 0, seen: 0, day: 0, nodes: 0, animals: 0, animalsTotal: 0 });
  const [followed, setFollowed] = useState<number | null>(null);
  const [edits, setEdits] = useState<{ count: number; recent: readonly VoxelBlockEdit[] }>({ count: 0, recent: [] });

  useEffect(() => { runningRef.current = running; }, [running]);

  useEffect(
    () =>
      client.onWorld((w) => {
        seen.current.clear();
        names.current.clear();
        resources.current = w.resources;
        animalKinds.current = [];
        animals.current = [];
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
        interacting: false,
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
    };
    update();
    return view.onEditsChanged(update);
  }, [info]);

  // Esc stops following; Q / E turn the camera — while this tab is showing.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') viewRef.current?.setFollow(null);
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = e.key.toLowerCase();
      if (key === 'q') viewRef.current?.rotateCamera(TURN_STEP);
      else if (key === 'e') viewRef.current?.rotateCamera(-TURN_STEP);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
    caption = (
      <>
        <p>
          <b>{counts.alive}</b> alive of {counts.seen} seen
          {counts.alive > counts.drawn && <span className="vwarn"> · only {counts.drawn} of them in this frame — the rest were dropped</span>}
          {' '}· day {counts.day} · {counts.nodes} resource nodes · {counts.animals} animals
          {counts.animalsTotal > counts.animals && <span className="vwarn"> (of {counts.animalsTotal} — the rest were dropped)</span>}
          {' '}· terrain <code>{info.terrainId}</code> ·
          labels are #id then the being&apos;s own name, or (lab designation) if it has not named itself ·{' '}
          {followed === null
            ? 'click a label to follow that being close up'
            : <>following <b>#{followed}</b> — click its label again or press Esc to see everyone</>}
          {' '}· scroll to zoom · Q / E turn the camera
        </p>
        <p>
          <b>Left-click</b> removes the block under the pointer, <b>right-click</b> places a stone block against the face
          under the pointer · blocks are <b>{info.blockM} m</b> cubes (the engine&apos;s voxel size; the world is not rescaled to 1 m) ·
          edits recorded: <b>{edits.count}</b>
          {edits.recent.length > 0 && (
            <>
              {' '}· latest:{' '}
              {edits.recent.map((e, i) => (
                <span key={edits.count - i}>
                  {i > 0 && '; '}tick {e.tick} {e.by} {e.action} ({e.block.x}, {e.block.y}, {e.block.z})
                </span>
              ))}
            </>
          )}{' '}
          <button onClick={() => viewRef.current?.resetWorld()}>Reset world</button>
        </p>
        <p className="vnote">
          The edit record lives in memory only: it is not saved to disk, and closing the lab or pressing Reset world (which
          rebuilds the terrain unedited) loses it. A tick is the lab run&apos;s tick when the edit was made; the record is not
          cleared when a new run starts. There is no inventory yet: removed blocks vanish and placed blocks come from nowhere.
          Only you can edit — the beings cannot dig or build yet. A being is drawn standing on the top face of the highest block
          at its position, so it drops one block when the block under it is removed and stands on top of a block placed there,
          but the ground still does not affect what a being decides: its mind does not know about blocks or edits.
        </p>
        <p className="vnote">
          <b>What is the run&apos;s own:</b> the terrain is built from the run&apos;s geography (its regions and heights): the sea,
          the lakes and the river are water where the run says water; coast is sand, wetland clay, mountains stone, forest,
          plains and hills grass. Heights are drawn true (1 m per run metre); there is no snow because the run has none. Trees,
          bushes, boulders and the small coloured blocks are the run&apos;s resource nodes at the run&apos;s positions (a coloured
          block is a kind with no fitting model: reeds, mushrooms, clay, salt, ores, water points). The animals are the
          run&apos;s wildlife, one body per animal, facing the way it last moved.
        </p>
        <p className="vnote">
          <b>What is still not true:</b> the run&apos;s {WORLD}-unit plane is squeezed onto this {info.sizeM.x.toFixed(0)} m
          terrain at <b>{info.metresPerUnit.toFixed(3)} m/unit</b>, so spacing is compressed about tenfold while bodies, trees
          and animals are drawn near life size — forests look crowded and distances here are not the run&apos;s. Resource
          stock is not drawn: a node looks the same full or picked bare. The ground does not affect what a being does: the
          run simulates on its own plane, the beings&apos; minds do not know about blocks, and a block edit changes this picture
          only, never the run. Water is drawn from the unedited ground; the run gives the river no depth, so it is a thin sheet
          over its bed.
          Each body is the Gahalla engine&apos;s default block figure, generated from the being&apos;s id: it is cosmetic —
          the mind did not choose it and does not know about it. Bodies are drawn at the engine&apos;s real size, not scaled
          to fit the squeezed plane. Walk vs idle follows the run&apos;s own activity (walking or fleeing → walk), not how far the
          body moves on screen: on the squeezed plane a walking body travels about 0.016 m/s at 1× and 0.5 m/s at 30×, so it
          walks nearly in place and its feet do not match its travel.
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
      <div className="voxelcaption">{caption}</div>
    </div>
  );
}
