/** Editing the points of a vector layer on the canvas: picking, dragging, adding and removing them. */
import { applyMatrix, invertMatrix, isSmooth, multiplyMatrix, readVector, writeVector, type Matrix, type Vec } from '@openpaper/core';
import { camera, getState, isReadOnly, setState, useEditor } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { getView } from '../view-prefs.ts';
import { lockAxis, type Segment } from './canvas-math.ts';
import { elementFor, layoutBox, viewportRect, type Rect } from './geometry.ts';
import { snapDirection } from './shapes.ts';
import {
  allPoints,
  changedShapes,
  deletePoints,
  hitTest,
  insertPoint,
  keyOf,
  moveHandle,
  movePoints,
  pathsOf,
  pointAt,
  pointsIn,
  pullHandles,
  setClosed,
  setSmooth,
  type EditShape,
  type Hit,
  type PointRef,
  type Side,
} from './vector-points.ts';

export interface VectorView {
  id: string;
  shapes: readonly EditShape[];
  selected: ReadonlySet<string>;
  hover: Hit;
  /** The area being selected, in screen px of the viewport. */
  marquee: Rect | null;
  /** Other points the dragged one is level with, in world coordinates. */
  lines: Segment[];
}

interface PointerLike {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** A layer being edited. Changes show at once; the server's version takes over when it has them all. */
interface Session {
  id: string;
  markup: string;
  /** The outlines in `markup`. */
  server: readonly EditShape[];
  shapes: readonly EditShape[];
  selected: ReadonlySet<string>;
  /** Changes on their way to the server. */
  pending: number;
  /** A shape is being taken out: the others get new numbers with the answer, so nothing is changed until then. */
  waiting: boolean;
}

interface Press {
  startX: number;
  startY: number;
  /** Where that was in the drawing: panning during a drag doesn't matter then. */
  start: Vec;
  moved: boolean;
  /** The shapes before the press, and with what the press itself added. */
  from: readonly EditShape[];
  base: readonly EditShape[];
}
type Drag = Press &
  (
    | { kind: 'points'; ref: PointRef; /** Pressed one of several: a plain click selects it alone. */ narrow: boolean }
    | { kind: 'handle'; ref: PointRef; side: Side }
    | { kind: 'pull'; ref: PointRef }
    | { kind: 'marquee'; keep: ReadonlySet<string> }
  );

const DRAG_THRESHOLD = 3;
/** How close a press has to be, in screen px. */
const REACH = 8;
const SNAP_REACH = 5;
/** A drawing with more points than this doesn't line up with its own: looking through them all takes too long. */
const MOST_TARGETS = 2000;
const NONE: ReadonlySet<string> = new Set();

let session: Session | null = null;
/** Finished, but with changes the server hasn't answered yet: they stay on screen until it has. */
const settling = new Set<Session>();
let drag: Drag | null = null;
let hover: Hit = null;
let marquee: Rect | null = null;
let lines: Segment[] = [];
/** When a press put a point on a line: a double-click there doesn't also turn it into a curve. */
let addedAt = 0;

let view: VectorView | null = null;
const listeners = new Set<() => void>();
export const getVectorView = () => view;
export function subscribeVector(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export const vectorActive = () => !!session;
export const vectorPointsSelected = () => !!session?.selected.size;

function show() {
  view = session && { id: session.id, shapes: session.shapes, selected: session.selected, hover, marquee, lines };
  for (const l of listeners) l();
}

/** The canvas draws the layer with the changes the server doesn't have yet. */
function draw(s: Session) {
  const edits = changedShapes(s.server, s.shapes);
  const { vectorDraft } = getState();
  if (edits.length) setState({ vectorDraft: { id: s.id, svg: writeVector(s.markup, edits) } });
  else if (vectorDraft?.id === s.id) setState({ vectorDraft: null });
}

const shapesOf = (markup: string): EditShape[] => readVector(markup).shapes.map(({ index, paths }) => ({ index, paths }));

/** The drawing's coordinates → the page (client px). */
function toClient(id: string): Matrix | null {
  const m = (elementFor(id) as SVGSVGElement | null)?.getScreenCTM?.();
  return m && m.a * m.d - m.b * m.c ? [m.a, m.b, m.c, m.d, m.e, m.f] : null;
}

/** The drawing's coordinates → the canvas viewport's screen px. */
export function vectorToScreen(id: string): Matrix | null {
  const m = toClient(id);
  const vr = viewportRect();
  return m && [m[0], m[1], m[2], m[3], m[4] - vr.left, m[5] - vr.top];
}

function toWorld(id: string): Matrix | null {
  const m = vectorToScreen(id);
  const { x, y, zoom } = camera();
  return m && multiplyMatrix([1 / zoom, 0, 0, 1 / zoom, -x / zoom, -y / zoom], m);
}

function localAt(id: string, e: PointerLike): Vec | null {
  const m = toClient(id);
  const back = m && invertMatrix(m);
  return back && applyMatrix(back, { x: e.clientX, y: e.clientY });
}

function hitAt(s: Session, e: PointerLike): Hit {
  const m = toClient(s.id);
  return m && hitTest(s.shapes, s.selected, { x: e.clientX, y: e.clientY }, m, REACH);
}

// ---- beginning and ending -------------------------------------------------------------------------------

/** Has this layer points that can be edited here? */
export function canEditPoints(id: string): boolean {
  const node = getState().doc?.nodes[id];
  return !!node && node.component === 'SVG' && !node.isLocked && !isReadOnly() && !!elementFor(id) && shapesOf(node.svg ?? '').some((s) => s.paths.length);
}

export function startVector(id: string): boolean {
  if (session?.id === id) return true;
  if (!canEditPoints(id)) return false;
  finishVector();
  const markup = getState().doc!.nodes[id]!.svg ?? '';
  const server = shapesOf(markup);
  setState({ selection: [id], tool: 'select', hoverId: null });
  session = { id, markup, server, shapes: server, selected: NONE, pending: 0, waiting: false };
  show();
  return true;
}

export function finishVector() {
  const s = session;
  if (!s) return;
  if (drag) s.shapes = drag.from;
  session = null;
  clearGesture();
  hover = null;
  if (s.pending) settling.add(s);
  else {
    s.shapes = s.server;
    draw(s);
  }
  show();
}

function clearGesture() {
  drag = null;
  marquee = null;
  lines = [];
}

const pointCount = (shapes: readonly EditShape[]) => shapes.map((x) => `${x.index}:${x.paths.map((p) => p.points.length)}`).join();

/** Take over what the server has, unless there are changes it hasn't answered. */
function settle(s: Session) {
  if (s.pending || (s === session && drag)) return;
  // An undo took points away or brought some back: the numbers the selection goes by mean others now.
  if (pointCount(s.server) !== pointCount(s.shapes)) s.selected = NONE;
  s.shapes = s.server;
  s.waiting = false;
}

async function commit(s: Session, from: readonly EditShape[]) {
  const edits = changedShapes(from, s.shapes);
  if (!edits.length) return;
  s.pending++;
  s.waiting = edits.some((e) => !e.paths.length);
  draw(s);
  try {
    await command({ type: 'editVector', nodeId: s.id, edits, box: layoutBox(s.id) ?? undefined });
  } catch {
    // Already told; the drawing goes back to what the server has.
  }
  s.pending--;
  if (!s.pending) settling.delete(s);
  settle(s);
  draw(s);
  if (s === session) show();
}

useEditor.subscribe((s, prev) => {
  if (session) {
    const node = s.doc?.nodes[session.id];
    const gone = !node || node.component !== 'SVG' || node.isLocked;
    const left = s.pageId !== prev.pageId || s.doc?.id !== prev.doc?.id || s.preview !== prev.preview || s.selection.length !== 1 || s.selection[0] !== session.id || !!s.editingTextId || (s.tool !== 'select' && s.tool !== 'hand');
    if (gone || left) finishVector();
  }
  if (s.doc === prev.doc) return;
  for (const edited of session ? [session, ...settling] : settling) {
    const markup = s.doc?.nodes[edited.id]?.svg;
    if (markup === edited.markup) continue;
    if (markup === undefined) {
      settling.delete(edited);
      if (getState().vectorDraft?.id === edited.id) setState({ vectorDraft: null });
      continue;
    }
    edited.markup = markup;
    edited.server = shapesOf(markup);
    const numbers = (list: readonly EditShape[]) => list.map((x) => `${x.index}:${x.paths.length}`).join();
    if (numbers(edited.server) !== numbers(edited.shapes)) {
      // Someone changed the drawing itself: what was being dragged may not be there any more.
      if (edited === session) clearGesture();
      edited.shapes = edited.server;
      edited.waiting = false;
      edited.selected = NONE;
    } else settle(edited);
    draw(edited);
  }
  if (session) show();
});

// ---- the pointer ----------------------------------------------------------------------------------------

/** A press on the canvas. False: there is nothing to follow. */
export function vectorDown(e: PointerLike): boolean {
  const s = session;
  const start = s && !s.waiting ? localAt(s.id, e) : null;
  if (!s || !start) return false;
  const hit = hitAt(s, e);
  const press: Press = { startX: e.clientX, startY: e.clientY, start, moved: false, from: s.shapes, base: s.shapes };
  hover = null;
  if (!hit) {
    if (!e.shiftKey) s.selected = NONE;
    drag = { ...press, kind: 'marquee', keep: s.selected };
  } else if (hit.kind === 'handle') {
    drag = { ...press, kind: 'handle', ref: hit, side: hit.side };
  } else if (hit.kind === 'segment') {
    const { shapes, added } = insertPoint(s.shapes, hit);
    s.shapes = shapes;
    s.selected = new Set([keyOf(added)]);
    addedAt = Date.now();
    drag = { ...press, base: shapes, kind: 'points', ref: added, narrow: false };
    draw(s);
  } else if (e.altKey) {
    s.selected = new Set([keyOf(hit)]);
    drag = { ...press, kind: 'pull', ref: hit };
  } else {
    const key = keyOf(hit);
    const was = s.selected.has(key);
    if (e.shiftKey && was) s.selected = new Set([...s.selected].filter((k) => k !== key));
    else if (e.shiftKey) s.selected = new Set([...s.selected, key]);
    else if (!was) s.selected = new Set([key]);
    drag = { ...press, kind: 'points', ref: hit, narrow: was && !e.shiftKey };
  }
  show();
  return true;
}

export function vectorHover(e: PointerLike) {
  if (!session) return;
  const next = session.waiting ? null : hitAt(session, e);
  if (JSON.stringify(next) === JSON.stringify(hover)) return;
  hover = next;
  show();
}

const snapping = (e: PointerLike) => getView().snap && !e.ctrlKey && !e.metaKey;

/** Where a dragged point goes: level with another point close by, else on a whole pixel. */
function snapTo(s: Session, base: readonly EditShape[], at: Vec, world: Matrix): { at: Vec; lines: Segment[] } {
  const near = SNAP_REACH / camera().zoom;
  const points = allPoints(base);
  let x: Vec | null = null;
  let y: Vec | null = null;
  if (points.length <= MOST_TARGETS) {
    for (const r of points) {
      if (s.selected.has(keyOf(r))) continue;
      const p = applyMatrix(world, pointAt(base, r)!);
      if (Math.abs(p.x - at.x) < Math.min(near, x ? Math.abs(x.x - at.x) : Infinity)) x = p;
      if (Math.abs(p.y - at.y) < Math.min(near, y ? Math.abs(y.y - at.y) : Infinity)) y = p;
    }
  }
  const to = { x: x ? x.x : Math.round(at.x), y: y ? y.y : Math.round(at.y) };
  return {
    at: to,
    lines: [...(x ? [{ x1: x.x, y1: x.y, x2: to.x, y2: to.y }] : []), ...(y ? [{ x1: y.x, y1: y.y, x2: to.x, y2: to.y }] : [])],
  };
}

export function vectorMove(e: PointerLike) {
  const s = session;
  const d = drag;
  if (!s || !d) return;
  if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return;
  d.moved = true;
  if (d.kind === 'marquee') {
    const m = vectorToScreen(s.id);
    const vr = viewportRect();
    marquee = { x: Math.min(d.startX, e.clientX) - vr.left, y: Math.min(d.startY, e.clientY) - vr.top, width: Math.abs(e.clientX - d.startX), height: Math.abs(e.clientY - d.startY) };
    if (m) s.selected = new Set([...d.keep, ...pointsIn(s.shapes, marquee, m)]);
    return show();
  }
  const world = toWorld(s.id);
  const back = world && invertMatrix(world);
  const now = localAt(s.id, e);
  const own = pointAt(d.base, d.ref);
  if (!world || !back || !now || !own) return;
  const by = { x: now.x - d.start.x, y: now.y - d.start.y };
  lines = [];
  if (d.kind === 'points') {
    // Shift-click took the pressed point out of the selection: there is nothing to drag.
    if (!s.selected.has(keyOf(d.ref))) return;
    const from = applyMatrix(world, own);
    let to = applyMatrix(world, { x: own.x + by.x, y: own.y + by.y });
    if (e.shiftKey) {
      const along = lockAxis(to.x - from.x, to.y - from.y);
      to = { x: along.dx ? to.x : from.x, y: along.dy ? to.y : from.y };
    }
    if (snapping(e)) {
      const snapped = snapTo(s, d.base, to, world);
      // Along one axis the other one stays exactly where it was.
      to = { x: e.shiftKey && to.x === from.x ? from.x : snapped.at.x, y: e.shiftKey && to.y === from.y ? from.y : snapped.at.y };
      if (!e.shiftKey) lines = snapped.lines;
    }
    const local = applyMatrix(back, to);
    s.shapes = movePoints(d.base, s.selected, { x: local.x - own.x, y: local.y - own.y });
  } else {
    const held = d.kind === 'handle' ? own[d.side]! : own;
    let to = applyMatrix(world, { x: held.x + by.x, y: held.y + by.y });
    if (e.shiftKey) to = snapDirection(applyMatrix(world, own), to);
    else if (snapping(e)) to = { x: Math.round(to.x), y: Math.round(to.y) };
    const local = applyMatrix(back, to);
    s.shapes = d.kind === 'handle' ? moveHandle(d.base, d.ref, d.side, local, e.altKey) : pullHandles(d.base, d.ref, local);
  }
  draw(s);
  show();
}

export function vectorUp() {
  const s = session;
  const d = drag;
  if (!s || !d) return;
  clearGesture();
  if (d.kind === 'points' && !d.moved && d.narrow) s.selected = new Set([keyOf(d.ref)]);
  if (d.kind !== 'marquee') void commit(s, d.from);
  show();
}

/** Escape during a drag: back to how it was. */
export function vectorCancel() {
  if (!session || !drag) return;
  if (drag.base !== drag.from) session.selected = NONE;
  session.shapes = drag.from;
  clearGesture();
  settle(session);
  draw(session);
  show();
}

/** On a point: a corner becomes a curve and the other way round. Off the drawing: done. */
export function vectorDoubleClick(e: PointerLike) {
  const s = session;
  if (!s || s.waiting) return;
  const hit = hitAt(s, e);
  if (!hit) return finishVector();
  if (hit.kind !== 'point' || Date.now() - addedAt < 600) return;
  change(s, setSmooth(s.shapes, [keyOf(hit)], !isSmooth(pointAt(s.shapes, hit)!)));
}

// ---- what the keys and the bar do -----------------------------------------------------------------------

function change(s: Session, shapes: EditShape[]) {
  const from = s.shapes;
  s.shapes = shapes;
  void commit(s, from);
  show();
}

/** Something to change: points are selected, and the drawing isn't waiting for the server. */
const ready = () => (session && !session.waiting && !drag && session.selected.size ? session : null);

export function vectorDelete() {
  const s = ready();
  if (!s) return;
  const { selected } = s;
  s.selected = NONE;
  change(s, deletePoints(s.shapes, selected));
}

export function vectorSmooth(smooth: boolean) {
  const s = ready();
  if (s) change(s, setSmooth(s.shapes, s.selected, smooth));
}

/** Join the ends of the paths with selected points (of the only path when none is), or open them. */
export function vectorClose(closed: boolean) {
  if (!session || session.waiting || drag) return;
  const paths = vectorPaths(session);
  if (paths.length) change(session, setClosed(session.shapes, paths, closed));
}

const vectorPaths = (v: { shapes: readonly EditShape[]; selected: ReadonlySet<string> }) =>
  v.selected.size ? pathsOf(v.selected) : v.shapes.length === 1 && v.shapes[0]!.paths.length === 1 ? [{ shape: v.shapes[0]!.index, path: 0 }] : [];

/** What the bar says about the selected points. */
export function vectorState(v: VectorView): { points: number; smooth: boolean; corner: boolean; closed: boolean | null } {
  const points = [...v.selected].map((k) => {
    const [shape, path, point] = k.split(':').map(Number) as [number, number, number];
    return pointAt(v.shapes, { shape, path, point });
  });
  const paths = vectorPaths(v).map((r) => v.shapes.find((s) => s.index === r.shape)?.paths[r.path]);
  return {
    points: points.length,
    smooth: points.length > 0 && points.every((p) => !!p && isSmooth(p)),
    corner: points.length > 0 && points.every((p) => !!p && !p.in && !p.out),
    closed: paths.length ? paths.every((p) => p?.closed) : null,
  };
}

export function vectorSelectAll() {
  if (!session || drag) return;
  session.selected = new Set(allPoints(session.shapes).map(keyOf));
  show();
}

/** Move the selected points by a step on the canvas. */
export function vectorNudge(dx: number, dy: number) {
  const s = ready();
  const world = s && toWorld(s.id);
  const back = world && invertMatrix(world);
  if (!s || !back) return;
  const zero = applyMatrix(back, { x: 0, y: 0 });
  const to = applyMatrix(back, { x: dx, y: dy });
  change(s, movePoints(s.shapes, s.selected, { x: to.x - zero.x, y: to.y - zero.y }));
}
