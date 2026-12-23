/** Snapping while moving, resizing and drawing: which edge lines up with what, and the lines that show it. Pure. */
import type { Box, Distance, Segment } from './canvas-math.ts';

/** What a box can line up with. */
export interface SnapTargets {
  /** Layers next to the moving one: their edges and middles, and the gaps between them. */
  boxes: Box[];
  /** The frame around it: its edges and middle. */
  frame?: Box | null;
  /** Single positions: ruler guides, columns of a layout guide. */
  x: number[];
  y: number[];
}

export interface SnapView {
  /** Alignment lines, from the snapped layer to the farthest one it lines up with. */
  lines: Segment[];
  /** Equal gaps next to each other. */
  gaps: Distance[];
}

export const NO_SNAP: SnapView = { lines: [], gaps: [] };

const around = (t: SnapTargets) => (t.frame ? [...t.boxes, t.frame] : t.boxes);

const EPS = 0.51; // whole-pixel landing can be half a pixel off a middle

type Axis = 'x' | 'y';
const start = (b: Box, a: Axis) => (a === 'x' ? b.x : b.y);
const size = (b: Box, a: Axis) => (a === 'x' ? b.width : b.height);
const end = (b: Box, a: Axis) => start(b, a) + size(b, a);
const middle = (b: Box, a: Axis) => start(b, a) + size(b, a) / 2;
const other = (a: Axis): Axis => (a === 'x' ? 'y' : 'x');
const edges = (b: Box, a: Axis) => [start(b, a), middle(b, a), end(b, a)];
export const moveBox = (b: Box, dx: number, dy: number): Box => ({ ...b, x: b.x + dx, y: b.y + dy });

/** The smallest correction that brings one of `from` onto one of `to`, within `limit`. */
function nearest(from: number[], to: number[], limit: number): number | null {
  let best: number | null = null;
  for (const f of from) for (const t of to) if (Math.abs(t - f) <= limit && (best === null || Math.abs(t - f) < Math.abs(best))) best = t - f;
  return best;
}

/** Neighbours in a row (or column) with the box: boxes that overlap it across the axis, split by side. */
function neighbours(box: Box, boxes: Box[], a: Axis) {
  const o = other(a);
  const inLine = boxes.filter((b) => start(b, o) < end(box, o) && end(b, o) > start(box, o));
  const mid = middle(box, a);
  return {
    before: inLine.filter((b) => middle(b, a) < mid).sort((p, q) => end(q, a) - end(p, a)),
    after: inLine.filter((b) => middle(b, a) >= mid).sort((p, q) => start(p, a) - start(q, a)),
  };
}

/** Starts at which the box would have equal gaps to its neighbours: centred between two, or continuing a rhythm. */
function spacedStarts(box: Box, boxes: Box[], a: Axis): number[] {
  const { before, after } = neighbours(box, boxes, a);
  const out: number[] = [];
  const s = size(box, a);
  const [b1, b2] = before;
  const [a1, a2] = after;
  if (b1 && a1 && start(a1, a) - end(b1, a) > s) out.push((end(b1, a) + start(a1, a) - s) / 2);
  if (b1 && b2 && start(b1, a) > end(b2, a)) out.push(end(b1, a) + (start(b1, a) - end(b2, a)));
  if (a1 && a2 && start(a2, a) > end(a1, a)) out.push(start(a1, a) - (start(a2, a) - end(a1, a)) - s);
  return out;
}

const segment = (a: Axis, at: number, from: number, to: number): Segment => (a === 'x' ? { x1: at, y1: from, x2: at, y2: to } : { x1: from, y1: at, x2: to, y2: at });

/** Lines for every edge of `box` that now sits on a target. `only`: the edges being dragged. */
function alignmentLines(box: Box, targets: SnapTargets, a: Axis, only: number[]): Segment[] {
  const o = other(a);
  const lines: Segment[] = [];
  for (const at of only) {
    let from = start(box, o);
    let to = end(box, o);
    let hit = false;
    let exact = at;
    for (const b of around(targets)) {
      const e = edges(b, a).find((v) => Math.abs(v - at) < EPS);
      if (e === undefined) continue;
      hit = true;
      exact = e;
      from = Math.min(from, start(b, o));
      to = Math.max(to, end(b, o));
    }
    if (hit) lines.push(segment(a, exact, from, to));
  }
  return lines;
}

/** The gaps on either side of the box and the ones beyond, where they are equal. */
function equalGaps(box: Box, boxes: Box[], a: Axis): Distance[] {
  const { before, after } = neighbours(box, boxes, a);
  const o = other(a);
  const gap = (p: Box | undefined, q: Box | undefined): (Distance & { gap: number }) | null => {
    if (!p || !q) return null;
    const value = start(q, a) - end(p, a);
    if (value < 0.5) return null;
    const at = (Math.max(start(p, o), start(q, o)) + Math.min(end(p, o), end(q, o))) / 2;
    return { ...segment(o, at, end(p, a), start(q, a)), value, axis: a, gap: value };
  };
  const left = gap(before[0], box);
  const right = gap(box, after[0]);
  const near = (p: { gap: number } | null, q: { gap: number } | null) => !!p && !!q && Math.abs(p.gap - q.gap) < 1.01;
  const out = new Set<Distance>();
  const beyondLeft = gap(before[1], before[0]);
  const beyondRight = gap(after[0], after[1]);
  if (near(left, right)) [left, right].forEach((g) => out.add(g!));
  if (near(left, beyondLeft)) [left, beyondLeft].forEach((g) => out.add(g!));
  if (near(right, beyondRight)) [right, beyondRight].forEach((g) => out.add(g!));
  return [...out];
}

/**
 * Correction for a box being moved so that it lines up (edges and middles) or sits at equal gaps, whichever is
 * closer, within `limit`. `axes`: directions that may be corrected (Shift-drag keeps one still).
 */
export function snapMove(box: Box, targets: SnapTargets, limit: number, axes: { x: boolean; y: boolean } = { x: true, y: true }): { dx: number; dy: number } {
  const along = (a: Axis): number => {
    if (!axes[a]) return 0;
    const aligned = nearest(edges(box, a), [...around(targets).flatMap((b) => edges(b, a)), ...targets[a]], limit);
    const spaced = nearest([start(box, a)], spacedStarts(box, targets.boxes, a), limit);
    if (aligned === null) return spaced ?? 0;
    // An alignment wins a tie: equal gaps are the weaker hint.
    return spaced !== null && Math.abs(spaced) < Math.abs(aligned) - 0.01 ? spaced : aligned;
  };
  return { dx: along('x'), dy: along('y') };
}

/** What a box that has landed lines up with. */
export function snapView(box: Box, targets: SnapTargets, axes: { x: boolean; y: boolean } = { x: true, y: true }): SnapView {
  const lines: Segment[] = [];
  const gaps: Distance[] = [];
  for (const a of ['x', 'y'] as const) {
    if (!axes[a]) continue;
    lines.push(...alignmentLines(box, targets, a, edges(box, a)));
    gaps.push(...equalGaps(box, targets.boxes, a));
  }
  return { lines, gaps };
}

/**
 * Snap the dragged edges of a box being resized or drawn: `sx`/`sy` say which edge moves (-1 start, 1 end,
 * 0 none). Returns the box with those edges corrected.
 */
export function snapEdges(box: Box, sx: number, sy: number, targets: SnapTargets, limit: number): Box {
  let { x, y, width, height } = box;
  if (sx) {
    const d = nearest([sx > 0 ? x + width : x], [...around(targets).flatMap((b) => edges(b, 'x')), ...targets.x], limit) ?? 0;
    if (sx > 0) width += d;
    else ((x += d), (width -= d));
  }
  if (sy) {
    const d = nearest([sy > 0 ? y + height : y], [...around(targets).flatMap((b) => edges(b, 'y')), ...targets.y], limit) ?? 0;
    if (sy > 0) height += d;
    else ((y += d), (height -= d));
  }
  return width >= 1 && height >= 1 ? { x, y, width, height } : box;
}

/** Lines for the edges a resize is dragging. */
export function edgeView(box: Box, sx: number, sy: number, targets: SnapTargets): SnapView {
  const lines: Segment[] = [];
  if (sx) lines.push(...alignmentLines(box, targets, 'x', [sx > 0 ? box.x + box.width : box.x]));
  if (sy) lines.push(...alignmentLines(box, targets, 'y', [sy > 0 ? box.y + box.height : box.y]));
  return { lines, gaps: [] };
}

/** A point being drawn to, moved onto the nearest edge, middle or guide within reach. */
export function snapPoint(p: { x: number; y: number }, targets: SnapTargets, limit: number): { x: number; y: number } {
  const along = (a: Axis) => nearest([p[a]], [...around(targets).flatMap((b) => edges(b, a)), ...targets[a]], limit) ?? 0;
  return { x: p.x + along('x'), y: p.y + along('y') };
}

/** A layer is dropped into frames bigger than it: one of the same size is a neighbour it passes over. */
export function fitsIn(box: Box, frame: Box): boolean {
  const spareX = frame.width - box.width;
  const spareY = frame.height - box.height;
  return spareX > -0.5 && spareY > -0.5 && (spareX > 0.5 || spareY > 0.5);
}
