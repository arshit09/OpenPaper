import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import { BASE_CSS, keyframesCss, tokenVars } from '@openpaper/core';
import { camera, getState, setCamera, setState, useEditor } from '../../state/store.ts';
import { pushView } from '../../sync/session.ts';
import { NodeView } from './NodeView.tsx';
import { Overlay } from './Overlay.tsx';
import { TextEditor } from './TextEditor.tsx';
import { DragGhost } from './DragGhost.tsx';
import { GridOverlay } from './GridOverlay.tsx';
import { MeasureOverlay } from './MeasureOverlay.tsx';
import { Rulers } from './Rulers.tsx';
import { ZoomOverlay } from './ZoomOverlay.tsx';
import { clientToWorld, pickTarget, rectsIntersect, setViewportElement, unionRects, watchLayout, worldRectOf, viewportRect } from './geometry.ts';
import {
  cancelGesture,
  fitRect,
  gestureKind,
  getModes,
  onDoubleClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
  setModes,
  subscribeModes,
  zoomAt,
} from './interactions.ts';
import { cameraForViewport, nextZoomLevel, visibleWorld } from './canvas-math.ts';
import { vectorActive } from './vector-edit.ts';
import { useDocumentFonts } from './fonts.ts';
import { restartAnimations } from './motion.ts';
import { getView, setView, useView } from '../view-prefs.ts';

/** Paused (Alt+P): the design's CSS animations are taken off; playing again starts them over. */
const STILL_CSS = '[data-op-world][data-op-still] [data-op-id],[data-op-world][data-op-still] [data-op-id] *{animation:none!important}';

/** Outlines (Shift+O): layers without their paint, in lines one screen px wide (--op-line). */
const LINE = '#777';
const OUTLINE_CSS = `[data-op-world][data-op-outlines] :is([data-op-id],[data-op-id] *){background:none!important;box-shadow:none!important;border-color:transparent!important;color:transparent!important;text-shadow:none!important;-webkit-text-stroke:var(--op-line) ${LINE}!important;filter:none!important;backdrop-filter:none!important;mask:none!important;opacity:1!important}
[data-op-world][data-op-outlines] [data-op-id]:not(svg){outline:var(--op-line) solid ${LINE}!important;outline-offset:calc(var(--op-line) * -1)}
[data-op-world][data-op-outlines] :is(img,video)[data-op-id]{object-position:-99999px 0!important}
[data-op-world][data-op-outlines] [data-op-id] :is(canvas,iframe){visibility:hidden!important}
[data-op-world][data-op-outlines] svg[data-op-id] *{fill:none!important;stroke:${LINE}!important;stroke-width:var(--op-line)!important;vector-effect:non-scaling-stroke}`;

/** Only these layers show (focus mode, presenting). A layer may sit in a hidden frame: visibility allows that. */
function onlyCss(ids: readonly string[]): string {
  const shown = ids.map((id) => `[data-op-id="${CSS.escape(id)}"]`).join(',');
  return `[data-op-world] [data-op-id]:not(:is(${shown}),:is(${shown}) *){visibility:hidden!important}\n[data-op-world] :is(${shown}){visibility:visible}`;
}

const CURSORS: Record<string, string> = {
  select: 'default',
  hand: 'grab',
  scale: 'default',
  frame: 'crosshair',
  section: 'crosshair',
  rectangle: 'crosshair',
  ellipse: 'crosshair',
  line: 'crosshair',
  arrow: 'crosshair',
  polygon: 'crosshair',
  star: 'crosshair',
  pen: 'crosshair',
  text: 'text',
  pencil: 'crosshair',
  comment: 'crosshair',
};

/** Fit all top-level content (or the given ids) into the viewport. */
export function zoomToFit(ids?: string[], padding = 80) {
  const s = getState();
  const doc = s.doc;
  const page = doc && s.pageId ? doc.pages[s.pageId] : undefined;
  if (!doc || !page) return;
  const targets = ids ?? doc.nodes[page.rootId]?.children ?? [];
  const rect = unionRects(targets.map((id) => worldRectOf(id)).filter((r): r is NonNullable<typeof r> => !!r));
  const vr = viewportRect();
  if (!rect || rect.width === 0 || rect.height === 0) {
    setCamera({ x: vr.width / 2 - 360, y: 80, zoom: 1 });
    return;
  }
  fitRect(rect, padding);
}

/**
 * Put back the camera a page was left with: this tab's, else the one the server remembered (kept
 * centred on a canvas of another size). Not when it would show none of the page's layers (they moved,
 * or the page was empty then): the caller fits them instead.
 */
function restoreCamera(pageId: string): boolean {
  const s = getState();
  const vr = viewportRect();
  const saved = s.pageViews[pageId]?.viewport;
  const cam = s.cameras[pageId] ?? (saved ? cameraForViewport(saved, vr) : null);
  const page = s.doc?.pages[pageId];
  if (!cam || !page) return false;
  const rects = (s.doc!.nodes[page.rootId]?.children ?? []).map((id) => worldRectOf(id)).filter((r): r is NonNullable<typeof r> => !!r);
  const shown = visibleWorld(cam, vr);
  if (rects.length && !rects.some((r) => rectsIntersect(r, shown))) return false;
  if (cam !== s.cameras[pageId]) setCamera(cam, pageId);
  return true;
}

export function zoomBy(factor: number) {
  const vr = viewportRect();
  zoomAt(camera().zoom * factor, vr.width / 2, vr.height / 2);
}

/** Zoom to an exact level around the viewport center. */
export function zoomTo(zoom: number) {
  const vr = viewportRect();
  zoomAt(zoom, vr.width / 2, vr.height / 2);
}

/** Zoom in/out to the next stop (… 50%, 100%, 200% …). */
export function zoomStep(direction: 1 | -1) {
  zoomTo(nextZoomLevel(camera().zoom, direction));
}

export function Canvas() {
  const ref = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const pageId = useEditor((s) => s.pageId);
  const cam = useEditor((s) => (s.pageId && s.cameras[s.pageId]) || null);
  const tool = useEditor((s) => s.tool);
  const modes = useSyncExternalStore(subscribeModes, getModes);
  const rootChildren = useEditor((s) => {
    const page = s.doc && s.pageId ? s.doc.pages[s.pageId] : undefined;
    return page ? s.doc!.nodes[page.rootId]?.children : undefined;
  });
  const canvasColor = useEditor((s) => (s.doc && s.pageId ? s.doc.pages[s.pageId]?.canvasColor : undefined));
  const tokens = useEditor((s) => s.doc?.tokens);
  const vars = useMemo(() => tokenVars(tokens ?? []), [tokens]);
  const keyframes = useEditor((s) => s.doc?.keyframes);
  const sheet = useMemo(() => `${BASE_CSS}\n${STILL_CSS}\n${keyframesCss(keyframes ?? [])}`, [keyframes]);
  const paused = useEditor((s) => s.animationsPaused);
  const epoch = useEditor((s) => s.animationEpoch);
  const outlines = useView((v) => v.outlines);
  const focus = useView((v) => v.focus);
  const presented = useView((v) => (v.present ? v.present.ids[v.present.index] : undefined));
  const only = useMemo(() => (presented ? onlyCss([presented]) : focus?.length ? onlyCss(focus) : ''), [presented, focus]);
  useDocumentFonts();

  // Replay: every CSS and SVG animation on the page starts over.
  useEffect(() => {
    if (epoch && world.current) restartAnimations(world.current);
  }, [epoch]);

  // A layout effect: the first-visit fit below measures this viewport before the first paint.
  useLayoutEffect(() => {
    const el = ref.current;
    setViewportElement(el);
    if (!el || !world.current) return;
    const unwatch = watchLayout(el, world.current);
    const wheel = (e: WheelEvent) => {
      if (scrollsItself(e)) {
        // The control scrolls; pinch / Ctrl+wheel must still never zoom the page.
        if (e.ctrlKey || e.metaKey) e.preventDefault();
        return;
      }
      onWheel(e);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    const move = (e: PointerEvent) => {
      // Alt may go down while another window has focus; pointer events still report it.
      if (e.altKey !== getModes().alt) setModes({ alt: e.altKey });
      // Gestures follow the pointer anywhere; hover only hit-tests over the canvas itself, not over
      // panels or the dock (whose own hover would be undone) or controls drawn on the canvas.
      if (gestureKind()) return onPointerMove(e);
      const target = e.target as Element | null;
      if (target && el.contains(target) && !target.closest('[data-op-overlay-ui]')) onPointerMove(e);
      else if (target && el.contains(target) && getState().hoverId) setState({ hoverId: null });
    };
    const leave = () => {
      if (!gestureKind() && getState().hoverId) setState({ hoverId: null });
    };
    const up = (e: PointerEvent) => onPointerUp(e);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    // A pen or touch press taken over by the system: drop the gesture instead of leaving it stuck.
    window.addEventListener('pointercancel', cancelGesture);
    el.addEventListener('pointerleave', leave);
    return () => {
      setViewportElement(null);
      unwatch();
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelGesture);
      el.removeEventListener('pointerleave', leave);
    };
  }, []);

  // A page shown for the first time on this canvas, or without a camera: back to where it was left,
  // else fit its content. An empty page is fitted again when it gets its first layers. A layout
  // effect: it runs once the layers are in the DOM and before the browser paints, so opening a file
  // never flashes a wrong view first (a heavy page took ~400 ms to paint at 100%).
  const hadContent = useRef<Record<string, boolean>>({});
  const hasContent = (rootChildren?.length ?? 0) > 0;
  const hasCamera = !!cam;
  useLayoutEffect(() => {
    if (!pageId) return;
    const before = hadContent.current[pageId];
    if (before === undefined || !getState().cameras[pageId]) {
      if (!restoreCamera(pageId)) zoomToFit();
    } else if (hasContent && !before) zoomToFit();
    hadContent.current[pageId] = hasContent;
  }, [pageId, hasContent, hasCamera]);

  // Panning reports the viewport a few times a second, not every frame.
  useEffect(() => {
    // The view of a presentation isn't one to come back to.
    if (!getView().present) pushView(250);
  }, [cam]);

  const view = cam ?? { x: 0, y: 0, zoom: 1 };
  const worldStyle = {
    position: 'absolute',
    left: 0,
    top: 0,
    transformOrigin: '0 0',
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
    ...(outlines ? { '--op-line': `${1 / view.zoom}px` } : {}),
    ...vars,
  } as CSSProperties;
  const cursor = modes.panning
    ? 'grabbing'
    : modes.zoom
      ? modes.alt
        ? 'zoom-out'
        : 'zoom-in'
      : modes.space
        ? 'grab'
        : (CURSORS[tool] ?? 'default');

  return (
    <div
      ref={ref}
      className="op-canvas"
      style={{
        position: 'relative',
        overflow: 'hidden',
        background: presented ? '#111' : canvasColor || 'var(--op-canvas)',
        cursor,
        touchAction: 'none',
        userSelect: 'none',
      }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('[data-op-overlay-ui]')) return;
        (document.activeElement as HTMLElement | null)?.blur?.();
        onPointerDown(e.nativeEvent);
      }}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('[data-op-overlay-ui]')) return;
        onDoubleClick(e.nativeEvent);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (presented || gestureKind() || vectorActive() || (e.target as HTMLElement).closest('[data-op-overlay-ui]')) return;
        const s = getState();
        if (s.editingTextId) return;
        const target = pickTarget(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
        if (!target) setState({ selection: [] });
        else if (!s.selection.includes(target)) setState({ selection: [target] });
        setView({ menu: { x: e.clientX, y: e.clientY, world: clientToWorld(e.clientX, e.clientY) } });
      }}
    >
      <style>{sheet}</style>
      {outlines && <style>{OUTLINE_CSS}</style>}
      {only && <style>{only}</style>}
      <div ref={world} data-op-world data-op-still={paused ? '' : undefined} data-op-outlines={outlines ? '' : undefined} style={worldStyle}>
        {rootChildren?.map((id) => <NodeView key={id} id={id} />)}
        <DragGhost />
        <TextEditor />
      </div>
      {!presented && (
        <>
          <GridOverlay />
          <Overlay />
          <MeasureOverlay />
          <ZoomOverlay />
          <Rulers />
        </>
      )}
    </div>
  );
}

/** Is a wheel over a control on the canvas (a long prompt) for that control to scroll, rather than the canvas? */
function scrollsItself(e: WheelEvent): boolean {
  const target = e.target as Element | null;
  const ui = target?.closest?.('[data-op-overlay-ui]');
  if (!ui) return false;
  for (let el: Element | null = target; el && el !== ui.parentElement; el = el.parentElement) {
    if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight + 1) continue;
    const overflow = getComputedStyle(el).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return true;
  }
  return false;
}

const TEXT_INPUTS = /^(text|search|email|url|tel|password|number|date|datetime-local|month|time|week|range)$/i;

/** Is the event aimed at something that takes typing (text fields, editable text, selects, sliders)? */
export function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  if (!t || typeof t.tagName !== 'string') return false;
  if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.getAttribute('role') === 'combobox') return true;
  return t.tagName === 'INPUT' && TEXT_INPUTS.test((t as HTMLInputElement).type || 'text');
}
