import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { camera, useEditor } from '../../state/store.ts';
import { setGuide } from '../view-actions.ts';
import { getView, setView, useView } from '../view-prefs.ts';
import { rulerStep } from './canvas-math.ts';
import { clientToWorld, unionRects, viewportRect, worldRectOf, type Rect } from './geometry.ts';

export const RULER = 20;
type Axis = 'x' | 'y';

/** Rulers along the top and left edge, and the guides pulled out of them (Shift+R). */
export function Rulers() {
  const on = useView((v) => v.rulers);
  return on ? <Shown /> : null;
}

/** A guide being dragged: where it came from (null: a ruler) and where it is now. */
interface Drag {
  axis: Axis;
  from: number | null;
  at: number;
  /** Back over its ruler: letting go there removes it. */
  gone: boolean;
}

function Shown() {
  const cam = useEditor((s) => (s.pageId ? s.cameras[s.pageId] : undefined)) ?? { x: 0, y: 0, zoom: 1 };
  const guides = useEditor((s) => (s.doc && s.pageId ? s.doc.pages[s.pageId]?.guides : undefined));
  const readOnly = useEditor((s) => !!s.preview);
  const picked = useView((v) => v.guide);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Until the server's answer is on screen, a moved guide is drawn where it was dropped.
  const [settled, setSettled] = useState<Drag | null>(null);
  useEffect(() => setSettled(null), [guides]);
  // Picking layers lets go of the guide, or Delete would take it instead of them.
  const selection = useEditor((s) => s.selection);
  useEffect(() => {
    if (getView().guide) setView({ guide: null });
  }, [selection]);

  const begin = (axis: Axis, from: number | null) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (readOnly) return;
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    let state: Drag = { axis, from, at: from ?? 0, gone: from === null };
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 3) return;
      moved = true;
      const world = clientToWorld(ev.clientX, ev.clientY);
      const vr = viewportRect();
      state = { axis, from: ev.altKey ? null : from, at: Math.round(world[axis]), gone: axis === 'x' ? ev.clientX - vr.left < RULER : ev.clientY - vr.top < RULER };
      setDrag(state);
    };
    const finish = (ev: PointerEvent | KeyboardEvent) => {
      if (ev instanceof KeyboardEvent) {
        if (ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        moved = false;
      }
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('keydown', finish, true);
      setDrag(null);
      if (!moved) {
        // A click picks the guide, so Delete can remove it.
        if (from !== null && ev.type === 'pointerup') setView({ guide: { axis, at: from } });
        return;
      }
      setView({ guide: state.gone ? null : { axis, at: state.at } });
      if (state.from === null && state.gone) return;
      if (state.from !== state.at || state.gone) {
        setSettled(state);
        setGuide(axis, state.from, state.gone ? null : state.at);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('keydown', finish, true);
  };

  const live = drag ?? settled;
  const lines = (['x', 'y'] as const).flatMap((axis) => {
    const own = (guides?.[axis] ?? []).filter((at) => !(live && live.axis === axis && live.from === at)).map((at) => ({ axis, at, live: false }));
    return live && live.axis === axis && !live.gone ? [...own, { axis, at: live.at, live: true }] : own;
  });
  const toScreen = (axis: Axis, at: number) => Math.round(at * cam.zoom + cam[axis]);

  return (
    <div data-op-rulers style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {lines.map(({ axis, at, live: moving }) => {
        const p = toScreen(axis, at);
        const on = moving || (picked?.axis === axis && picked.at === at);
        return (
          <div
            key={`${axis}${at}${moving ? 'm' : ''}`}
            className={`op-ruler-guide ${axis}${on ? ' picked' : ''}`}
            data-op-overlay-ui
            data-op-guide={`${axis}:${at}`}
            title={moving ? undefined : `Guide at ${at}. Drag it back to the ruler to remove it; Alt+drag copies it`}
            onPointerDown={begin(axis, at)}
            style={axis === 'x' ? { left: p - 3 } : { top: p - 3 }}
          >
            {moving && <span className="op-guide-value">{at}</span>}
          </div>
        );
      })}
      <Ruler axis="x" cam={cam} onPointerDown={begin('y', null)} />
      <Ruler axis="y" cam={cam} onPointerDown={begin('x', null)} />
      <div className="op-ruler-corner" data-op-overlay-ui />
    </div>
  );
}

/** One ruler, painted on a canvas: dozens of ticks move with every pan step. */
function Ruler({ axis, cam, onPointerDown }: { axis: Axis; cam: { x: number; y: number; zoom: number }; onPointerDown: (e: React.PointerEvent) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [length, setLength] = useState(0);
  const selection = useEditor((s) => s.selection);
  // What is selected marks its extent; it moves with edits and drags.
  const doc = useEditor((s) => s.doc);
  const transient = useEditor((s) => s.transient);

  useLayoutEffect(() => {
    const el = ref.current!;
    const watch = new ResizeObserver(() => setLength(axis === 'x' ? el.clientWidth : el.clientHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, [axis]);

  useLayoutEffect(() => {
    const el = ref.current!;
    const ctx = el.getContext('2d');
    if (!ctx || !length) return;
    const dpr = window.devicePixelRatio || 1;
    const w = axis === 'x' ? length : RULER;
    const h = axis === 'x' ? RULER : length;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }
    const css = getComputedStyle(el);
    const color = (name: string) => css.getPropertyValue(name).trim();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = color('--op-panel');
    ctx.fillRect(0, 0, w, h);
    const { zoom } = camera();
    const offset = cam[axis];
    const box = unionRects(selection.map((id) => worldRectOf(id)).filter((r): r is Rect => !!r));
    if (box) {
      const from = (axis === 'x' ? box.x : box.y) * zoom + offset;
      const size = (axis === 'x' ? box.width : box.height) * zoom;
      ctx.fillStyle = 'rgba(13, 153, 255, 0.18)';
      if (axis === 'x') ctx.fillRect(from, 0, size, RULER);
      else ctx.fillRect(0, from, RULER, size);
    }
    const step = rulerStep(zoom);
    // Five parts to a numbered step, or as many as it has whole pixels.
    const parts = Math.min(5, step);
    const small = step / parts;
    ctx.strokeStyle = color('--op-border-strong');
    ctx.fillStyle = color('--op-text-3');
    ctx.font = `9px ${color('--op-font')}`;
    ctx.beginPath();
    for (let k = Math.floor(-offset / zoom / small); k * small * zoom + offset < length; k++) {
      const p = Math.round(k * small * zoom + offset) + 0.5;
      const big = k % parts === 0;
      const tick = big ? 7 : 4;
      if (axis === 'x') {
        ctx.moveTo(p, RULER - tick);
        ctx.lineTo(p, RULER);
      } else {
        ctx.moveTo(RULER - tick, p);
        ctx.lineTo(RULER, p);
      }
      if (!big) continue;
      const label = String(Math.round(k * small * 100) / 100);
      if (axis === 'x') ctx.fillText(label, p + 3, 9);
      else {
        ctx.save();
        ctx.translate(9, p - 3);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();
  }, [axis, length, cam, selection, doc, transient]);

  return (
    <canvas
      ref={ref}
      className={`op-ruler ${axis}`}
      data-op-overlay-ui
      data-op-ruler={axis}
      title={axis === 'x' ? 'Drag down for a horizontal guide' : 'Drag right for a vertical guide'}
      onPointerDown={onPointerDown}
    />
  );
}
