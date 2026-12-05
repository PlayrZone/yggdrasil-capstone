import React, { useEffect, useRef, useState } from 'react';
import { createLabVoxelView } from '@gahalla/lab-voxel-view';
import { WORLD } from '@yggdrasil/engine';
import type { SimClient } from '../sim/client.js';
import { GOAL_NONE, goalWord } from '../sim/protocol.js';
import { conditionWord, displayName, movingFor, nextFrameAt, readableActivity, targetFps } from '../beings.js';
import type { VoxelBeing, VoxelViewHandle } from './seam.js';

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
  const [info, setInfo] = useState<VoxelViewHandle['info'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [counts, setCounts] = useState({ alive: 0, drawn: 0, seen: 0, day: 0 });
  const [followed, setFollowed] = useState<number | null>(null);

  useEffect(() => { runningRef.current = running; }, [running]);

  useEffect(
    () =>
      client.onWorld(() => {
        seen.current.clear();
        names.current.clear();
        setCounts({ alive: 0, drawn: 0, seen: 0, day: 0 });
      }),
    [client],
  );

  // Frame buffers go back to the worker after the listeners return, so read synchronously.
  useEffect(
    () =>
      client.onFrame((f) => {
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
        const next = { alive: f.beingsAlive, drawn: f.beings, seen: seen.current.size, day: f.day };
        setCounts((prev) =>
          prev.alive === next.alive && prev.drawn === next.drawn && prev.seen === next.seen && prev.day === next.day ? prev : next);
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
      view.render();
      setFollowed(view.followId);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, info]);

  // Esc stops following, while this tab is showing.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') viewRef.current?.setFollow(null);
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
          {' '}· day {counts.day} · terrain <code>{info.terrainId}</code> ·
          labels are #id then the being&apos;s own name, or (lab designation) if it has not named itself ·{' '}
          {followed === null
            ? 'click a label to follow that being close up'
            : <>following <b>#{followed}</b> — click its label again or press Esc to see everyone</>}
          {' '}· scroll to zoom
        </p>
        <p className="vnote">
          The ground does not yet affect what a being does: the run still simulates on its own flat {WORLD}-unit plane,
          and this terrain only supplies the height each being is drawn at — beings can stand in water or on cliffs their
          own world does not know about. The run&apos;s plane is squeezed onto this {info.sizeM.x.toFixed(0)} m terrain at{' '}
          <b>{info.metresPerUnit.toFixed(3)} m/unit</b>, so distances here are not the run&apos;s.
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
