import { apply, multiply, rotation, scaling, translation, type Matrix, type Vec } from './matrix.ts';

/**
 * Vector paths as people edit them: points with a curve handle on either side. Every SVG path and basic shape
 * reads into this (arcs and quadratic curves become cubic ones) and writes back as `d`.
 */

/** A point of a path. Handles are places on the canvas, not offsets; without one the line leaves it straight. */
export interface PathPoint extends Vec {
  in?: Vec;
  out?: Vec;
}

/** One line of a path, from its first point to its last (and back to the first when closed). */
export interface SubPath {
  points: PathPoint[];
  closed: boolean;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const NEAR = 1e-6;
const same = (a: Vec, b: Vec, within = NEAR) => Math.abs(a.x - b.x) <= within && Math.abs(a.y - b.y) <= within;
const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

// ---- reading --------------------------------------------------------------------------------------------

/** Numbers in path data may touch (`1-2`, `.5.5`), and arc flags may be written without spaces (`a1 1 0 011 1`). */
function tokens(d: string): Array<{ cmd: string; args: number[] }> {
  const out: Array<{ cmd: string; args: number[] }> = [];
  for (const m of d.matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi)) {
    const cmd = m[1]!;
    const args: number[] = [];
    let rest = m[2]!;
    const arc = cmd.toLowerCase() === 'a';
    for (;;) {
      rest = rest.replace(/^[\s,]+/, '');
      if (!rest) break;
      const flag = arc && (args.length % 7 === 3 || args.length % 7 === 4);
      const n = (flag ? /^[01]/ : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i).exec(rest);
      if (!n) break;
      args.push(Number(n[0]));
      rest = rest.slice(n[0].length);
    }
    out.push({ cmd, args });
  }
  return out;
}

/** An elliptical arc as cubic curves (SVG 2, appendix B.2.4), without the starting point. */
function arcToCubics(from: Vec, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Vec): Array<[Vec, Vec, Vec]> {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (same(from, to)) return [];
  if (!rx || !ry) return [[from, to, to]];
  const phi = (turn * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const reach = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (reach > 1) {
    rx *= Math.sqrt(reach);
    ry *= Math.sqrt(reach);
  }
  const over = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, over) / (rx * rx * y1 * y1 + ry * ry * x1 * x1));
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const start = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx);
  let sweepBy = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - start;
  if (sweep && sweepBy < 0) sweepBy += Math.PI * 2;
  if (!sweep && sweepBy > 0) sweepBy -= Math.PI * 2;
  const pieces = Math.max(1, Math.ceil(Math.abs(sweepBy) / (Math.PI / 2) - 1e-9));
  const step = sweepBy / pieces;
  const pull = (4 / 3) * Math.tan(step / 4);
  // The unit circle, stretched, turned and moved onto the arc.
  const onto = multiply(multiply(translation(cos * cx1 - sin * cy1 + (from.x + to.x) / 2, sin * cx1 + cos * cy1 + (from.y + to.y) / 2), rotation(turn)), scaling(rx, ry));
  const out: Array<[Vec, Vec, Vec]> = [];
  for (let i = 0; i < pieces; i++) {
    const a = start + step * i;
    const b = a + step;
    out.push([
      apply(onto, { x: Math.cos(a) - pull * Math.sin(a), y: Math.sin(a) + pull * Math.cos(a) }),
      apply(onto, { x: Math.cos(b) + pull * Math.sin(b), y: Math.sin(b) - pull * Math.cos(b) }),
      i === pieces - 1 ? { ...to } : apply(onto, { x: Math.cos(b), y: Math.sin(b) }),
    ]);
  }
  return out;
}

const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7 };

type Mirror = { kind: 'c' | 'q'; at: Vec } | null;

/** Read an SVG path's `d`. What can't be read ends the path there, as browsers do. */
export function parsePath(d: string): SubPath[] {
  const out: SubPath[] = [];
  /** The path being drawn, once it has a line. */
  const pen: { path: SubPath | null } = { path: null };
  let at: Vec = { x: 0, y: 0 };
  let start: Vec = at;
  /** The curve handle a smooth command (S, T) mirrors, and the kind of curve it came from. */
  let last: Mirror = null;

  const open = (): SubPath => {
    if (!pen.path) out.push((pen.path = { points: [{ ...at }], closed: false }));
    return pen.path;
  };
  const line = (to: Vec) => {
    open().points.push({ ...to });
    at = to;
  };
  const curve = (c1: Vec, c2: Vec, to: Vec) => {
    const { points } = open();
    const from = points[points.length - 1]!;
    if (!same(c1, from)) from.out = c1;
    points.push({ ...to, ...(same(c2, to) ? {} : { in: c2 }) });
    at = to;
  };

  for (const { cmd, args } of tokens(d)) {
    const kind = cmd.toLowerCase();
    if (kind === 'z') {
      if (pen.path) pen.path.closed = true;
      pen.path = null;
      at = start;
      last = null;
      continue;
    }
    const count = ARGS[kind]!;
    if (args.length < count) return tidy(out);
    for (let i = 0; i + count <= args.length; i += count) {
      const a = args.slice(i, i + count);
      const from = cmd === kind ? at : { x: 0, y: 0 };
      const p = (k: number): Vec => ({ x: from.x + a[k]!, y: from.y + a[k + 1]! });
      let handle: Mirror = null;
      if (kind === 'm' && i === 0) {
        at = start = p(0);
        pen.path = null;
        // A move alone draws nothing; `open` starts the path with the first line.
      } else if (kind === 'm' || kind === 'l') line(p(0));
      else if (kind === 'h') line({ x: from.x + a[0]!, y: at.y });
      else if (kind === 'v') line({ x: at.x, y: from.y + a[0]! });
      else if (kind === 'c' || kind === 's') {
        const c1 = kind === 'c' ? p(0) : last?.kind === 'c' ? { x: 2 * at.x - last.at.x, y: 2 * at.y - last.at.y } : at;
        const c2 = p(kind === 'c' ? 2 : 0);
        handle = { kind: 'c', at: c2 };
        curve(c1, c2, p(kind === 'c' ? 4 : 2));
      } else if (kind === 'q' || kind === 't') {
        const c: Vec = kind === 'q' ? p(0) : last?.kind === 'q' ? { x: 2 * at.x - last.at.x, y: 2 * at.y - last.at.y } : at;
        const to = p(kind === 'q' ? 2 : 0);
        handle = { kind: 'q', at: c };
        curve(lerp(at, c, 2 / 3), lerp(to, c, 2 / 3), to);
      } else {
        const to = p(5);
        for (const [c1, c2, end] of arcToCubics(at, a[0]!, a[1]!, a[2]!, a[3] === 1, a[4] === 1, to)) curve(c1, c2, end);
      }
      last = handle;
    }
  }
  return tidy(out);
}

/** A closed path that also draws back to its start has that point twice: once is enough. */
function tidy(paths: SubPath[]): SubPath[] {
  for (const p of paths) {
    const first = p.points[0]!;
    const end = p.points[p.points.length - 1]!;
    if (!p.closed || p.points.length < 3 || !same(first, end, 1e-4)) continue;
    p.points.pop();
    if (end.in) first.in = end.in;
  }
  return paths.filter((p) => p.points.length > 1);
}

/** How far a handle reaches to draw a quarter circle of radius 1. */
const QUARTER = 0.5522847498307936;

export function ellipsePath(cx: number, cy: number, rx: number, ry: number): SubPath {
  const kx = rx * QUARTER;
  const ky = ry * QUARTER;
  return {
    closed: true,
    points: [
      { x: cx, y: cy - ry, in: { x: cx - kx, y: cy - ry }, out: { x: cx + kx, y: cy - ry } },
      { x: cx + rx, y: cy, in: { x: cx + rx, y: cy - ky }, out: { x: cx + rx, y: cy + ky } },
      { x: cx, y: cy + ry, in: { x: cx + kx, y: cy + ry }, out: { x: cx - kx, y: cy + ry } },
      { x: cx - rx, y: cy, in: { x: cx - rx, y: cy + ky }, out: { x: cx - rx, y: cy - ky } },
    ],
  };
}

/** Corner radii of a box: top-left, then clockwise. */
export type CornerRadii = readonly [Vec, Vec, Vec, Vec];

/** A box with rounded corners. Radii that don't fit shrink together, as CSS does. */
export function boxPath(x: number, y: number, width: number, height: number, radii?: CornerRadii): SubPath {
  const right = x + width;
  const bottom = y + height;
  const corners: Vec[] = [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }];
  if (!radii || radii.every((r) => r.x <= 0 || r.y <= 0)) return { closed: true, points: corners };
  const fit = Math.min(
    1,
    width / Math.max(NEAR, radii[0].x + radii[1].x),
    width / Math.max(NEAR, radii[3].x + radii[2].x),
    height / Math.max(NEAR, radii[0].y + radii[3].y),
    height / Math.max(NEAR, radii[1].y + radii[2].y)
  );
  const points: PathPoint[] = [];
  const add = (p: PathPoint) => {
    // Corners that meet (a pill, a circle) share the point between them.
    const prev = points[points.length - 1];
    if (!prev || !same(prev, p, 1e-4)) return void points.push(p);
    if (p.out) prev.out = p.out;
  };
  corners.forEach((corner, i) => {
    const r = { x: Math.max(0, radii[i]!.x) * fit, y: Math.max(0, radii[i]!.y) * fit };
    if (!r.x || !r.y) return add({ ...corner });
    // Clockwise: the side coming in and the one going out swap between x and y at every corner.
    const sx = i === 0 || i === 3 ? 1 : -1;
    const sy = i < 2 ? 1 : -1;
    const onSide = { x: corner.x, y: corner.y + sy * r.y };
    const onTop = { x: corner.x + sx * r.x, y: corner.y };
    const sideHandle = { x: corner.x, y: corner.y + sy * r.y * (1 - QUARTER) };
    const topHandle = { x: corner.x + sx * r.x * (1 - QUARTER), y: corner.y };
    if (i % 2 === 0) {
      add({ ...onSide, out: sideHandle });
      add({ ...onTop, in: topHandle });
    } else {
      add({ ...onTop, out: topHandle });
      add({ ...onSide, in: sideHandle });
    }
  });
  const first = points[0]!;
  const end = points[points.length - 1]!;
  if (points.length > 2 && same(first, end, 1e-4)) {
    points.pop();
    if (end.in) first.in = end.in;
  }
  return { closed: true, points };
}

// ---- writing --------------------------------------------------------------------------------------------

const num = (n: number) => String(Math.round(n * 1000) / 1000 || 0);
const xy = (p: Vec) => `${num(p.x)} ${num(p.y)}`;

/** The pieces of a path, one per line or curve: from point `i` to the next one. */
export function segmentCount(path: SubPath): number {
  return path.closed ? path.points.length : path.points.length - 1;
}

export interface PathSegment {
  from: PathPoint;
  to: PathPoint;
  /** Handles, on the points themselves where there are none. */
  c1: Vec;
  c2: Vec;
  curved: boolean;
}

export function segmentAt(path: SubPath, i: number): PathSegment {
  const from = path.points[i]!;
  const to = path.points[(i + 1) % path.points.length]!;
  return { from, to, c1: from.out ?? from, c2: to.in ?? to, curved: !!(from.out || to.in) };
}

/** Write paths as an SVG `d`. */
export function formatPath(paths: readonly SubPath[]): string {
  return paths
    .filter((p) => p.points.length > 1)
    .map((p) => {
      let d = `M${xy(p.points[0]!)}`;
      const count = segmentCount(p);
      for (let i = 0; i < count; i++) {
        const s = segmentAt(p, i);
        // Closing draws the last straight side itself.
        if (s.curved) d += `C${xy(s.c1)} ${xy(s.c2)} ${xy(s.to)}`;
        else if (!p.closed || i < count - 1) d += `L${xy(s.to)}`;
      }
      return p.closed ? `${d}Z` : d;
    })
    .join('');
}

// ---- geometry -------------------------------------------------------------------------------------------

export function transformPath(path: SubPath, m: Matrix): SubPath {
  return {
    closed: path.closed,
    points: path.points.map((p) => ({ ...apply(m, p), ...(p.in ? { in: apply(m, p.in) } : {}), ...(p.out ? { out: apply(m, p.out) } : {}) })),
  };
}

const bezier = (a: number, b: number, c: number, d: number, t: number) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

export function pointOn(s: PathSegment, t: number): Vec {
  if (!s.curved) return lerp(s.from, s.to, t);
  return { x: bezier(s.from.x, s.c1.x, s.c2.x, s.to.x, t), y: bezier(s.from.y, s.c1.y, s.c2.y, s.to.y, t) };
}

/** Where a cubic turns around on one axis. */
function turns(a: number, b: number, c: number, d: number): number[] {
  const qa = -a + 3 * b - 3 * c + d;
  const qb = 2 * (a - 2 * b + c);
  const qc = b - a;
  if (Math.abs(qa) < 1e-9) return Math.abs(qb) < 1e-9 ? [] : [-qc / qb];
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return [];
  const r = Math.sqrt(disc);
  return [(-qb + r) / (2 * qa), (-qb - r) / (2 * qa)];
}

/** The box the paths fill, curves included (without line width). */
export function pathBounds(paths: readonly SubPath[]): Bounds | null {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p: Vec) => {
    x1 = Math.min(x1, p.x);
    y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x);
    y2 = Math.max(y2, p.y);
  };
  for (const path of paths) {
    path.points.forEach(add);
    for (let i = 0; i < segmentCount(path); i++) {
      const s = segmentAt(path, i);
      if (!s.curved) continue;
      for (const t of [...turns(s.from.x, s.c1.x, s.c2.x, s.to.x), ...turns(s.from.y, s.c1.y, s.c2.y, s.to.y)]) if (t > 0 && t < 1) add(pointOn(s, t));
    }
  }
  return x1 <= x2 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

/** Add a point on segment `i` without changing the path's shape. */
export function splitSegment(path: SubPath, i: number, t: number): SubPath {
  const s = segmentAt(path, i);
  const points = path.points.map((p) => ({ ...p }));
  const next = (i + 1) % points.length;
  let added: PathPoint;
  if (!s.curved) added = pointOn(s, t);
  else {
    const a = lerp(s.from, s.c1, t);
    const b = lerp(s.c1, s.c2, t);
    const c = lerp(s.c2, s.to, t);
    const ab = lerp(a, b, t);
    const bc = lerp(b, c, t);
    added = { ...lerp(ab, bc, t), in: ab, out: bc };
    points[i]!.out = a;
    points[next]!.in = c;
  }
  points.splice(i + 1, 0, added);
  return { closed: path.closed, points };
}

/** The place on a path closest to `p`. */
export function nearestOn(path: SubPath, p: Vec): { segment: number; t: number; at: Vec; distance: number } | null {
  let best: { segment: number; t: number; at: Vec; distance: number } | null = null;
  const away = (at: Vec) => Math.hypot(at.x - p.x, at.y - p.y);
  for (let i = 0; i < segmentCount(path); i++) {
    const s = segmentAt(path, i);
    let t: number;
    if (!s.curved) {
      const dx = s.to.x - s.from.x;
      const dy = s.to.y - s.from.y;
      const len = dx * dx + dy * dy;
      t = len ? Math.min(1, Math.max(0, ((p.x - s.from.x) * dx + (p.y - s.from.y) * dy) / len)) : 0;
    } else {
      const steps = 32;
      t = 0;
      let least = Infinity;
      for (let k = 0; k <= steps; k++) {
        const d = away(pointOn(s, k / steps));
        if (d < least) [least, t] = [d, k / steps];
      }
      // Close in on it from the nearest sample.
      for (let width = 1 / steps; width > 1e-5; width /= 2) {
        for (const c of [t - width / 2, t + width / 2]) {
          const d = c >= 0 && c <= 1 ? away(pointOn(s, c)) : Infinity;
          if (d < least) [least, t] = [d, c];
        }
      }
    }
    const at = pointOn(s, t);
    const distance = away(at);
    if (!best || distance < best.distance) best = { segment: i, t, at, distance };
  }
  return best;
}

/** Round a corner into a curve: handles along the line between its neighbours, a third of the way to each. */
export function smoothPoint(path: SubPath, i: number): PathPoint {
  const p = path.points[i]!;
  const n = path.points.length;
  const prev = path.points[i - 1] ?? (path.closed ? path.points[n - 1] : undefined);
  const next = path.points[i + 1] ?? (path.closed ? path.points[0] : undefined);
  const a = prev ?? p;
  const b = next ?? p;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const reach = (q: Vec) => Math.hypot(q.x - p.x, q.y - p.y) / 3;
  return {
    x: p.x,
    y: p.y,
    ...(prev ? { in: { x: p.x - dir.x * reach(prev), y: p.y - dir.y * reach(prev) } } : {}),
    ...(next ? { out: { x: p.x + dir.x * reach(next), y: p.y + dir.y * reach(next) } } : {}),
  };
}

/** The two handles of a point lie on one line through it, so the curve runs through smoothly. */
export function isSmooth(p: PathPoint): boolean {
  if (!p.in || !p.out) return false;
  const a = { x: p.x - p.in.x, y: p.y - p.in.y };
  const b = { x: p.out.x - p.x, y: p.out.y - p.y };
  const cross = a.x * b.y - a.y * b.x;
  const dot = a.x * b.x + a.y * b.y;
  return dot > 0 && Math.abs(cross) <= 0.02 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
}
