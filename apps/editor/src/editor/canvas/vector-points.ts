/** Changing the points of a drawing: what is under the pointer, and what a drag or a key makes of it. Pure. */
import { applyMatrix, isSmooth, nearestOn, smoothPoint, splitSegment, type Matrix, type PathPoint, type SubPath, type Vec, type VectorEdit } from '@openpaper/core';

/** One shape of the drawing: its number in the markup and its outline in the drawing's coordinates. */
export type EditShape = VectorEdit;

export interface PathRef {
  shape: number;
  path: number;
}
export interface PointRef extends PathRef {
  point: number;
}
export type Side = 'in' | 'out';

export type Hit =
  | ({ kind: 'point' } & PointRef)
  | ({ kind: 'handle'; side: Side } & PointRef)
  | ({ kind: 'segment'; segment: number; t: number; at: Vec } & PathRef)
  | null;

export const keyOf = (r: PointRef): string => `${r.shape}:${r.path}:${r.point}`;
export function refOf(key: string): PointRef {
  const [shape, path, point] = key.split(':').map(Number) as [number, number, number];
  return { shape, path, point };
}

export const pathAt = (shapes: readonly EditShape[], r: PathRef): SubPath | undefined => shapes.find((s) => s.index === r.shape)?.paths[r.path];
export const pointAt = (shapes: readonly EditShape[], r: PointRef): PathPoint | undefined => pathAt(shapes, r)?.points[r.point];

export function allPoints(shapes: readonly EditShape[]): PointRef[] {
  return shapes.flatMap((s) => s.paths.flatMap((p, path) => p.points.map((_, point) => ({ shape: s.index, path, point }))));
}

/** The same shapes with one path replaced (the others stay the same objects, so a change can be told). */
export function withPath(shapes: readonly EditShape[], r: PathRef, change: (p: SubPath) => SubPath): EditShape[] {
  return shapes.map((s) => (s.index === r.shape ? { ...s, paths: s.paths.map((p, i) => (i === r.path ? change(p) : p)) } : s));
}

const withPoint = (shapes: readonly EditShape[], r: PointRef, change: (p: PathPoint, path: SubPath) => PathPoint) =>
  withPath(shapes, r, (path) => ({ ...path, points: path.points.map((p, i) => (i === r.point ? change(p, path) : p)) }));

/** The curve handles on show: those of the selected points, and the ones their neighbours turn towards them. */
export function shownHandles(shapes: readonly EditShape[], selected: ReadonlySet<string>): Array<PointRef & { side: Side; from: Vec; at: Vec }> {
  const out = new Map<string, PointRef & { side: Side; from: Vec; at: Vec }>();
  const add = (r: PointRef, side: Side) => {
    const p = pointAt(shapes, r);
    if (p?.[side]) out.set(`${keyOf(r)}:${side}`, { ...r, side, from: p, at: p[side] });
  };
  for (const key of selected) {
    const r = refOf(key);
    const path = pathAt(shapes, r);
    if (!path) continue;
    const n = path.points.length;
    add(r, 'in');
    add(r, 'out');
    if (path.closed || r.point > 0) add({ ...r, point: (r.point + n - 1) % n }, 'out');
    if (path.closed || r.point < n - 1) add({ ...r, point: (r.point + 1) % n }, 'in');
  }
  return [...out.values()];
}

/** What a press at `at` (on screen) takes hold of. `toScreen`: the drawing's coordinates → the screen. */
export function hitTest(shapes: readonly EditShape[], selected: ReadonlySet<string>, at: Vec, toScreen: Matrix, reach: number): Hit {
  const away = (p: Vec) => {
    const s = applyMatrix(toScreen, p);
    return Math.hypot(s.x - at.x, s.y - at.y);
  };
  let best: { hit: Hit; distance: number } = { hit: null, distance: reach };
  for (const h of shownHandles(shapes, selected)) {
    const distance = away(h.at);
    if (distance < best.distance) best = { hit: { kind: 'handle', shape: h.shape, path: h.path, point: h.point, side: h.side }, distance };
  }
  // A point wins over a handle lying on it, so a corner can always be picked up. Where points are close together
  // they reach less far, which leaves some of the line between them to press.
  for (const s of shapes) {
    s.paths.forEach(({ points, closed }, path) => {
      const on = points.map((p) => applyMatrix(toScreen, p));
      const gap = (i: number, j: number) => {
        const [a, b] = [on[i], on[closed ? (j + on.length) % on.length : j]];
        return a && b && a !== b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity;
      };
      on.forEach((p, point) => {
        const distance = Math.hypot(p.x - at.x, p.y - at.y);
        if (distance > best.distance || distance > Math.max(4, Math.min(gap(point, point - 1), gap(point, point + 1)) / 3)) return;
        best = { hit: { kind: 'point', shape: s.index, path, point }, distance };
      });
    });
  }
  if (best.hit) return best.hit;
  const scale = Math.sqrt(Math.abs(toScreen[0] * toScreen[3] - toScreen[1] * toScreen[2])) || 1;
  const det = toScreen[0] * toScreen[3] - toScreen[1] * toScreen[2];
  if (!det) return null;
  const x = at.x - toScreen[4];
  const y = at.y - toScreen[5];
  const local = { x: (toScreen[3] * x - toScreen[2] * y) / det, y: (toScreen[0] * y - toScreen[1] * x) / det };
  let line: { hit: Hit; distance: number } = { hit: null, distance: reach };
  for (const s of shapes) {
    s.paths.forEach((p, path) => {
      const near = nearestOn(p, local);
      const distance = near ? near.distance * scale : Infinity;
      if (near && distance <= line.distance) line = { hit: { kind: 'segment', shape: s.index, path, segment: near.segment, t: near.t, at: near.at }, distance };
    });
  }
  return line.hit;
}

const shift = (p: PathPoint, by: Vec): PathPoint => ({
  x: p.x + by.x,
  y: p.y + by.y,
  ...(p.in ? { in: { x: p.in.x + by.x, y: p.in.y + by.y } } : {}),
  ...(p.out ? { out: { x: p.out.x + by.x, y: p.out.y + by.y } } : {}),
});

/** Points move with their handles. */
export function movePoints(shapes: readonly EditShape[], keys: Iterable<string>, by: Vec): EditShape[] {
  let out = [...shapes];
  for (const key of keys) out = withPoint(out, refOf(key), (p) => shift(p, by));
  return out;
}

/**
 * Drag a curve handle. On a smooth point the other one turns along and keeps its length (`free` breaks them
 * apart); a point without that handle gets one.
 */
export function moveHandle(shapes: readonly EditShape[], r: PointRef, side: Side, to: Vec, free: boolean): EditShape[] {
  return withPoint(shapes, r, (p) => {
    const next: PathPoint = { ...p, [side]: to };
    const other: Side = side === 'in' ? 'out' : 'in';
    if (!free && isSmooth(p)) next[other] = opposite(p, to, Math.hypot(p[other]!.x - p.x, p[other]!.y - p.y));
    return next;
  });
}

function opposite(p: Vec, handle: Vec, length: number): Vec {
  const d = Math.hypot(handle.x - p.x, handle.y - p.y) || 1;
  return { x: p.x - ((handle.x - p.x) / d) * length, y: p.y - ((handle.y - p.y) / d) * length };
}

/** Pull two new handles out of a point, one opposite the other. */
export function pullHandles(shapes: readonly EditShape[], r: PointRef, to: Vec): EditShape[] {
  return withPoint(shapes, r, (p) => ({ x: p.x, y: p.y, out: to, in: { x: 2 * p.x - to.x, y: 2 * p.y - to.y } }));
}

/** Round points off, or make corners of them. */
export function setSmooth(shapes: readonly EditShape[], keys: Iterable<string>, smooth: boolean): EditShape[] {
  let out = [...shapes];
  for (const key of keys) out = withPoint(out, refOf(key), (p, path) => (smooth ? (isSmooth(p) ? p : smoothPoint(path, refOf(key).point)) : { x: p.x, y: p.y }));
  return out;
}

/** Take points out; their neighbours join up. A line needs two points, an area three (or a curve). */
export function deletePoints(shapes: readonly EditShape[], keys: ReadonlySet<string>): EditShape[] {
  return shapes.map((s) => {
    if (!s.paths.some((p, path) => p.points.some((_, point) => keys.has(keyOf({ shape: s.index, path, point }))))) return s;
    const paths = s.paths.flatMap((p, path) => {
      const points = p.points.filter((_, point) => !keys.has(keyOf({ shape: s.index, path, point })));
      if (points.length === p.points.length) return [p];
      if (points.length < 2) return [];
      return [{ closed: p.closed && (points.length > 2 || points.some((q) => q.in || q.out)), points }];
    });
    return { ...s, paths };
  });
}

/** Add a point where a line was pressed. */
export function insertPoint(shapes: readonly EditShape[], hit: Extract<Hit, { kind: 'segment' }>): { shapes: EditShape[]; added: PointRef } {
  return { shapes: withPath(shapes, hit, (p) => splitSegment(p, hit.segment, hit.t)), added: { shape: hit.shape, path: hit.path, point: hit.segment + 1 } };
}

/** Join the ends of paths, or take the line between them out again. */
export function setClosed(shapes: readonly EditShape[], paths: readonly PathRef[], closed: boolean): EditShape[] {
  let out = [...shapes];
  for (const r of paths) out = withPath(out, r, (p) => (p.closed === closed || (closed && p.points.length < 3 && !p.points.some((q) => q.in || q.out)) ? p : { ...p, closed }));
  return out;
}

/** The paths that have one of the points. */
export function pathsOf(keys: Iterable<string>): PathRef[] {
  const out = new Map<string, PathRef>();
  for (const key of keys) {
    const { shape, path } = refOf(key);
    out.set(`${shape}:${path}`, { shape, path });
  }
  return [...out.values()];
}

/** Only what was changed, for the server. */
export const changedShapes = (before: readonly EditShape[], after: readonly EditShape[]): VectorEdit[] => after.filter((s) => before.find((b) => b.index === s.index) !== s);

/** Points inside a box on screen. */
export function pointsIn(shapes: readonly EditShape[], box: { x: number; y: number; width: number; height: number }, toScreen: Matrix): string[] {
  return allPoints(shapes)
    .filter((r) => {
      const p = applyMatrix(toScreen, pointAt(shapes, r)!);
      return p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
    })
    .map(keyOf);
}
