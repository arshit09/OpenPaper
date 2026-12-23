/** The pen: click for corners, drag for curves, click the first point (or press Enter) to finish. */
import { camera, getState, setState, useEditor } from '../../state/store.ts';
import { placeDrawing, type Container } from './drop.ts';
import type { Point } from './geometry.ts';
import { penDrawing, snapDirection, type PenPoint } from './shapes.ts';

export interface PenView {
  points: PenPoint[];
  /** Where the next point would go. */
  next: Point | null;
  /** The next click closes the shape. */
  closing: boolean;
}

let path: { points: PenPoint[]; container: Container; dragging: boolean } | null = null;
let view: PenView | null = null;
const listeners = new Set<() => void>();
const CLOSE_REACH = 8;

export const getPenView = () => view;
export function subscribePen(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
function show(next: Point | null, closing = false) {
  view = path ? { points: path.points.map((p) => ({ ...p })), next, closing } : null;
  for (const l of listeners) l();
}

export const penActive = () => !!path;

function onFirst(p: Point): boolean {
  const first = path?.points[0];
  return !!first && path!.points.length > 1 && Math.hypot(p.x - first.x, p.y - first.y) * camera().zoom < CLOSE_REACH;
}

const whole = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });

function placeOf(p: Point, shift: boolean): Point {
  const last = path?.points.at(-1);
  return whole(shift && last ? snapDirection(last, p) : p);
}

export function penDown(p: Point, container: Container, shift: boolean) {
  if (path && onFirst(p)) {
    void finishPen(true);
    return;
  }
  path ??= { points: [], container, dragging: false };
  path.points.push(placeOf(p, shift));
  path.dragging = true;
  show(null);
}

export function penMove(p: Point, shift: boolean) {
  if (!path) return;
  if (!path.dragging) {
    const closing = onFirst(p);
    show(closing ? { ...path.points[0]! } : placeOf(p, shift), closing);
    return;
  }
  const point = path.points.at(-1)!;
  const to = shift ? snapDirection(point, p) : p;
  const handle = { x: Math.round(to.x - point.x), y: Math.round(to.y - point.y) };
  if (Math.hypot(handle.x, handle.y) * camera().zoom < 4) delete point.handle;
  else point.handle = handle;
  show(null);
}

export function penUp() {
  if (path) path.dragging = false;
}

/** Take the last point back. */
export function penUndo() {
  if (!path) return;
  path.points.pop();
  path.dragging = false;
  if (!path.points.length) path = null;
  show(null);
}

export function cancelPen() {
  if (!path) return;
  path = null;
  show(null);
}

/** Keep what was drawn as a vector layer (a single point is nothing yet). */
export async function finishPen(closed = false) {
  const done = path;
  path = null;
  show(null);
  const drawing = done && penDrawing(done.points, closed);
  if (!done || !drawing) return;
  if (getState().tool === 'pen') setState({ tool: 'select' });
  await placeDrawing(done.container, drawing, closed ? 'Shape' : 'Path');
}

// Another tool finishes the path; another page or file has no place for it.
useEditor.subscribe((s, prev) => {
  if (!path) return;
  if (s.pageId !== prev.pageId || s.doc?.id !== prev.doc?.id || s.preview !== prev.preview) cancelPen();
  else if (s.tool !== prev.tool && s.tool !== 'pen') void finishPen();
});
