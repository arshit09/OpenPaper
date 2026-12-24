import { parseDocument } from 'htmlparser2';
import render from 'dom-serializer';
import { Element, type ChildNode } from 'domhandler';
import { apply, IDENTITY, invert, multiply, parseTransform, type Matrix, type Vec } from './matrix.ts';
import { boxPath, ellipsePath, formatPath, parsePath, transformPath, type SubPath } from './path.ts';

/** What a vector layer's markup draws: its shapes with their paint, and their outlines as editable paths. */

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'use']);
/** Drawings used by others (masks, clips, gradients): what they hold isn't drawn itself. */
const DEFINITIONS = new Set(['defs', 'mask', 'clippath', 'lineargradient', 'radialgradient', 'pattern', 'marker', 'symbol', 'filter']);

/** Paint a shape takes from the groups around it. */
const INHERITED = ['fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray'] as const;
export type SvgPaintProps = Partial<Record<(typeof INHERITED)[number], string>>;

export function declared(el: Element, prop: string): string | undefined {
  const inStyle = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(el.attribs.style ?? '')?.[1]?.trim();
  return inStyle ?? el.attribs[prop];
}

export interface DrawnShape {
  el: Element;
  paint: SvgPaintProps;
  /** The shape's own coordinates → the drawing's (its viewBox). null: a transform that isn't flat. */
  matrix: Matrix | null;
}

export interface Drawn {
  nodes: ChildNode[];
  root: Element | undefined;
  shapes: DrawnShape[];
}

/** Every drawn shape in the order it is painted, with the paint and transforms of the groups it is in. */
export function drawnShapes(markup: string): Drawn {
  const nodes = parseDocument(markup, { xmlMode: true, recognizeSelfClosing: true }).children;
  const shapes: DrawnShape[] = [];
  const root = nodes.find((n): n is Element => n instanceof Element);
  const walk = (list: ChildNode[], outer: SvgPaintProps, matrix: Matrix | null) => {
    for (const el of list) {
      if (!(el instanceof Element)) continue;
      const name = el.name.toLowerCase();
      if (DEFINITIONS.has(name)) continue;
      const paint = { ...outer };
      for (const prop of INHERITED) {
        const own = declared(el, prop);
        if (own !== undefined && own !== 'inherit') paint[prop] = own;
      }
      const own = el === root ? IDENTITY : parseTransform(declared(el, 'transform'));
      const m = matrix && own ? multiply(matrix, own) : null;
      if (SHAPES.has(name)) shapes.push({ el, paint, matrix: m });
      walk(el.children, paint, m);
    }
  };
  walk(nodes, { fill: '#000000', stroke: 'none', 'stroke-width': '1' }, IDENTITY);
  return { nodes, root, shapes };
}

export const renderDrawn = (nodes: ChildNode[]): string => render(nodes, { xmlMode: true, selfClosingTags: true });

// ---- the viewBox ----------------------------------------------------------------------------------------

/** The part of a drawing's plane its layer shows, and how it is fitted into the layer's box. */
export interface SvgView {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The drawing stretches with the layer instead of keeping its proportions. */
  stretch: boolean;
  align: Vec;
  slice: boolean;
}

export function viewOf(root: Element | undefined): SvgView | null {
  const box = (root?.attribs.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0) return null;
  const par = root!.attribs.preserveAspectRatio ?? '';
  const at = (min: RegExp, max: RegExp) => (min.test(par) ? 0 : max.test(par) ? 1 : 0.5);
  return {
    x: box[0]!,
    y: box[1]!,
    width: box[2]!,
    height: box[3]!,
    stretch: /\bnone\b/.test(par),
    align: { x: at(/xMin/, /xMax/), y: at(/YMin/, /YMax/) },
    slice: /\bslice\b/.test(par),
  };
}

/** The drawing's coordinates → the layer's box, whose top left corner is 0,0. */
export function viewMatrix(view: SvgView | null, width: number, height: number): Matrix {
  if (!view) return IDENTITY;
  const sx = width / view.width;
  const sy = height / view.height;
  if (view.stretch) return [sx, 0, 0, sy, -view.x * sx, -view.y * sy];
  const s = view.slice ? Math.max(sx, sy) : Math.min(sx, sy);
  return [s, 0, 0, s, (width - view.width * s) * view.align.x - view.x * s, (height - view.height * s) * view.align.y - view.y * s];
}

// ---- outlines -------------------------------------------------------------------------------------------

const GEOMETRY = ['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'x1', 'y1', 'x2', 'y2', 'pathLength'];

/** A basic shape's own outline; null for text, reused drawings and shapes without a size. */
function outlineOf(el: Element): SubPath[] | null {
  const n = (k: string, fallback = 0) => {
    const v = parseFloat(declared(el, k) ?? '');
    return Number.isFinite(v) ? v : fallback;
  };
  const listed = (closed: boolean): SubPath[] => {
    const v = (el.attribs.points ?? '').match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)?.map(Number) ?? [];
    const points = Array.from({ length: Math.floor(v.length / 2) }, (_, i) => ({ x: v[i * 2]!, y: v[i * 2 + 1]! }));
    return points.length > 1 ? [{ points, closed }] : [];
  };
  switch (el.name.toLowerCase()) {
    case 'path':
      return parsePath(el.attribs.d ?? '');
    case 'line':
      return [{ closed: false, points: [{ x: n('x1'), y: n('y1') }, { x: n('x2'), y: n('y2') }] }];
    case 'polyline':
      return listed(false);
    case 'polygon':
      return listed(true);
    case 'rect': {
      const [w, h] = [n('width'), n('height')];
      if (w <= 0 || h <= 0) return null;
      const rx = Math.min(w / 2, n('rx', n('ry')));
      const ry = Math.min(h / 2, n('ry', n('rx')));
      const r = { x: rx, y: ry };
      return [boxPath(n('x'), n('y'), w, h, [r, r, r, r])];
    }
    case 'circle':
      return n('r') > 0 ? [ellipsePath(n('cx'), n('cy'), n('r'), n('r'))] : null;
    case 'ellipse':
      return n('rx') > 0 && n('ry') > 0 ? [ellipsePath(n('cx'), n('cy'), n('rx'), n('ry'))] : null;
    default:
      return null;
  }
}

export interface VectorShape {
  /** Its place among the drawing's shapes: what an edit names it by. */
  index: number;
  /** In the drawing's coordinates (its viewBox). */
  paths: SubPath[];
  /** The shape's own coordinates → the drawing's. */
  matrix: Matrix;
  paint: SvgPaintProps;
}

export interface Vector {
  view: SvgView | null;
  shapes: VectorShape[];
  /** Something is drawn that has no path of its own (text, a reused symbol). */
  others: boolean;
}

/** The outlines a vector layer draws, for editing and combining. */
export function readVector(markup: string): Vector {
  const { root, shapes } = drawnShapes(markup);
  const out: VectorShape[] = [];
  let others = false;
  shapes.forEach((s, index) => {
    const paths = s.matrix && invert(s.matrix) ? outlineOf(s.el) : null;
    if (!paths) others = true;
    else out.push({ index, paths: paths.map((p) => transformPath(p, s.matrix!)), matrix: s.matrix!, paint: s.paint });
  });
  return { view: viewOf(root), shapes: out, others };
}

/** New outlines for shapes, in the drawing's coordinates; an empty list takes the shape out. */
export interface VectorEdit {
  index: number;
  paths: SubPath[];
}

/** The markup with other outlines, and another part of the plane in view when `view` is given. */
export function writeVector(markup: string, edits: readonly VectorEdit[], view?: { x: number; y: number; width: number; height: number }): string {
  const { nodes, root, shapes } = drawnShapes(markup);
  for (const { index, paths } of edits) {
    const shape = shapes[index];
    const back = shape?.matrix && invert(shape.matrix);
    if (!shape || !back) continue;
    const { el } = shape;
    if (!paths.length) {
      const siblings = el.parent?.children ?? nodes;
      const at = siblings.indexOf(el);
      if (at >= 0) siblings.splice(at, 1);
      continue;
    }
    const rest = Object.fromEntries(Object.entries(el.attribs).filter(([k]) => !GEOMETRY.includes(k)));
    el.attribs = { d: formatPath(paths.map((p) => transformPath(p, back))), ...rest };
    el.name = 'path';
  }
  if (root && view) {
    const n = (v: number) => String(Math.round(v * 1000) / 1000 || 0);
    root.attribs.viewBox = [view.x, view.y, view.width, view.height].map(n).join(' ');
    root.attribs.width = n(view.width);
    root.attribs.height = n(view.height);
  }
  return renderDrawn(nodes);
}

/** How much a transform scales lengths, on average (line widths scale by this). */
export const scaleOf = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** Box around the corners of a transformed box. */
export function boundsOfBox(m: Matrix, box: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ].map((p) => apply(m, p));
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
