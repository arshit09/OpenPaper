import { splitSvgMarkup } from '../html/sanitize.ts';
import { scopeSvgIds } from '../html/svg.ts';
import { displayName } from '../model/labels.ts';
import { isPositioned } from '../model/layout.ts';
import { createSubtree, deleteSubtree, OpError } from '../model/ops.ts';
import type { Transaction } from '../model/transaction.ts';
import type { NodeRecord } from '../model/types.ts';
import { pxValue, type StyleMap } from '../styles/css.ts';
import { combineRegions, isEmptyRegion, mergeRegions, type Region } from '../vector/combine.ts';
import type { CombineOperation } from '../vector/operations.ts';
import { boxBorder, boxFill, boxOutline, layerMatrix, shadowFilter, svgFill, type BoxFill } from '../vector/css-shape.ts';
import { apply, IDENTITY, multiply, translation, type Matrix } from '../vector/matrix.ts';
import { formatPath, pathBounds, transformPath, type Bounds, type SubPath } from '../vector/path.ts';
import { boundsOfBox, readVector, scaleOf, viewMatrix, writeVector, type VectorEdit, type VectorShape } from '../vector/svg.ts';

/** Combining shapes into one, turning them into editable vectors, and moving a vector's points. */

/** Where layers are laid out in their parent and how big they are, for those whose styles don't say. */
export type BoxOf = (id: string) => Bounds | null | undefined;

const n3 = (n: number) => String(Math.round(n * 1000) / 1000 || 0);
const px = (n: number) => `${Math.round(n * 100) / 100 || 0}px`;
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Whole pixels where the shape is on them but for rounding. */
const settle = (n: number) => (Math.abs(n - Math.round(n)) < 0.01 ? Math.round(n) : n);

/** Markup of a drawing that stretches with its layer, as the shape tools make them. */
const drawing = (box: Bounds, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${n3(box.width)}" height="${n3(box.height)}" viewBox="${n3(box.x)} ${n3(box.y)} ${n3(box.width)} ${n3(box.height)}" preserveAspectRatio="none" fill="none">${inner}</svg>`;

function boxIn(tx: Transaction, node: NodeRecord, boxOf?: BoxOf): Bounds {
  const placed = isPositioned(node, node.parentId ? tx.getNode(node.parentId) : undefined);
  const measured = boxOf?.(node.id);
  const own = (k: string) => pxValue(node.styles[k]);
  // The look of a layer in a layout is up to that layout; a placed one says where it is itself.
  const left = placed ? (own('left') ?? (node.styles.right === undefined ? 0 : null)) : null;
  const top = placed ? (own('top') ?? (node.styles.bottom === undefined ? 0 : null)) : null;
  const width = own('width') ?? measured?.width;
  const height = own('height') ?? measured?.height;
  if (!width || !height) throw new OpError(`"${displayName(node)}" has no size`);
  return { x: left ?? measured?.x ?? 0, y: top ?? measured?.y ?? 0, width, height };
}

/** A shape on its way into another layer. */
interface Piece {
  node: NodeRecord;
  /** Its own box (0,0) → the coordinates the pieces share. */
  matrix: Matrix;
  box: Bounds;
}

/** The shapes among these layers, groups opened up, in the order they are painted. */
function piecesOf(tx: Transaction, nodes: readonly NodeRecord[], outer: Matrix, boxOf?: BoxOf): Piece[] {
  return nodes.flatMap((node): Piece[] => {
    if (!node.isVisible) return [];
    const box = boxIn(tx, node, boxOf);
    const matrix = multiply(multiply(outer, translation(box.x, box.y)), layerMatrix(node.styles, box));
    if (node.component === 'Frame' && node.children.length) {
      if (boxFill(node.styles, box).kind !== 'none' || boxBorder(node.styles)) throw new OpError(`"${displayName(node)}" is a frame with layers in it: select the shapes themselves`);
      return piecesOf(tx, node.children.map((id) => tx.getNode(id)).filter((n): n is NodeRecord => !!n), matrix, boxOf);
    }
    if (node.component !== 'Rectangle' && node.component !== 'Frame' && node.component !== 'SVG') {
      throw new OpError(`"${displayName(node)}" is ${node.component === 'Image' ? 'an image' : `a ${node.component} layer`}: only shapes can be turned into one vector`);
    }
    return [{ node, matrix, box }];
  });
}

const painted = (s: VectorShape) => s.paint.fill !== 'none' && !(s.paths.length === 1 && s.paths[0]!.points.length < 3 && !s.paths[0]!.closed);

/** The area a layer covers, in the shared coordinates. */
function regionOf({ node, matrix, box }: Piece): Region {
  if (node.component !== 'SVG') return { paths: [transformPath(boxOutline(node.styles, box), matrix)], rule: 'nonzero' };
  const { view, shapes } = readVector(node.svg ?? '');
  const m = multiply(matrix, viewMatrix(view, box.width, box.height));
  const filled = shapes.filter(painted);
  // An outline drawing counts by what its lines enclose, when they do.
  const areas = filled.length ? filled : shapes.filter((s) => s.paths.some((p) => p.closed));
  const regions = areas.map((s): Region => ({ paths: s.paths.map((p) => transformPath(p, m)), rule: s.paint['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero' })).filter((r) => !isEmptyRegion(r));
  if (!regions.length) throw new OpError(`"${displayName(node)}" has no closed shape: a line has no area to combine`);
  return mergeRegions(regions);
}

/** Paint of one layer as SVG attributes, for a shape in the shared coordinates. */
interface Paint {
  attrs: string;
  defs: string;
  /** Line width in the shared coordinates. */
  line: number;
}

const DASH = { dashed: (w: number) => ` stroke-dasharray="${n3(w * 2)} ${n3(w)}"`, dotted: (w: number) => ` stroke-dasharray="0 ${n3(w * 2)}" stroke-linecap="round"` };

function boxPaint(node: NodeRecord, box: Bounds, matrix: Matrix, id: string): Paint {
  const fill: BoxFill = boxFill(node.styles, box);
  if (fill.kind === 'other') throw new OpError(`"${displayName(node)}" is filled with an image or a gradient a vector shape can’t hold: give it a color, or use it as a mask`);
  const border = boxBorder(node.styles);
  const { attr, defs } = svgFill(fill, matrix, id);
  const line = border ? border.width * scaleOf(matrix) : 0;
  const stroke = border ? ` stroke="${escape(border.color)}" stroke-width="${n3(line)}"${border.dash ? DASH[border.dash](line) : ''}` : '';
  return { attrs: `fill="${attr}"${stroke}`, defs, line };
}

function svgPaint(piece: Piece): Paint {
  const { view, shapes } = readVector(piece.node.svg ?? '');
  const shape = shapes.find(painted) ?? shapes[0];
  if (!shape) return { attrs: 'fill="#000000"', defs: '', line: 0 };
  const p = shape.paint;
  if (/url\(/i.test(`${p.fill} ${p.stroke}`)) throw new OpError(`"${displayName(piece.node)}" is painted with a gradient or pattern that can’t be kept: give it a color first`);
  const scale = scaleOf(multiply(piece.matrix, viewMatrix(view, piece.box.width, piece.box.height)));
  const line = p.stroke && p.stroke !== 'none' ? (parseFloat(p['stroke-width'] ?? '1') || 0) * scale : 0;
  const keep = (k: 'fill-opacity' | 'stroke-opacity' | 'stroke-linejoin' | 'stroke-linecap') => (p[k] ? ` ${k}="${escape(p[k])}"` : '');
  return {
    attrs: `fill="${escape(p.fill ?? '#000000')}"${keep('fill-opacity')}${line ? ` stroke="${escape(p.stroke!)}" stroke-width="${n3(line)}"${keep('stroke-opacity')}${keep('stroke-linejoin')}${keep('stroke-linecap')}` : ''}`,
    defs: '',
    line,
  };
}

/** The parts of a layer's look that live outside its fill, for the vector that takes its place. */
function effectsOf(styles: StyleMap): StyleMap {
  const out: StyleMap = {};
  for (const k of ['opacity', 'mixBlendMode']) if (styles[k] !== undefined) out[k] = styles[k];
  const filter = [styles.filter, shadowFilter(styles.boxShadow)].filter((f) => f && f !== 'none').join(' ');
  if (filter) out.filter = filter;
  return out;
}

const LABELS: Record<CombineOperation | 'flatten', string> = { union: 'Union', subtract: 'Subtract', intersect: 'Intersect', exclude: 'Exclude', flatten: 'Vector' };

/** The layers to work on in the order they are painted, and the parent they share. */
function selected(tx: Transaction, ids: readonly string[]): { nodes: NodeRecord[]; parent: NodeRecord } {
  const nodes = [...new Set(ids)].map((id) => {
    const node = tx.getNode(id);
    if (!node) throw new OpError(`Node not found: ${id}`);
    return node;
  });
  const parent = nodes[0]?.parentId ? tx.getNode(nodes[0].parentId) : undefined;
  if (!parent) throw new OpError('Select the shapes to combine');
  if (nodes.some((n) => n.parentId !== parent.id)) throw new OpError('Only layers with the same parent can be combined');
  return { nodes: nodes.sort((a, b) => parent.children.indexOf(a.id) - parent.children.indexOf(b.id)), parent };
}

/** Put a drawing where the layers it was made of were, and take those out. */
function replaceWith(tx: Transaction, nodes: readonly NodeRecord[], parent: NodeRecord, svg: string, box: Bounds, label: string, styles: StyleMap): string {
  const placed = nodes.every((n) => isPositioned(n, parent));
  const place: StyleMap = placed ? { ...(nodes.some((n) => n.styles.position === 'absolute') ? { position: 'absolute' } : {}), left: px(box.x), top: px(box.y) } : { flexShrink: '0' };
  // In a layout, layers don't overlap: the first one's place is the result's. Elsewhere it stays in front.
  const index = parent.children.indexOf((placed ? nodes[nodes.length - 1]! : nodes[0]!).id) + (placed ? 1 : 0);
  const id = createSubtree(tx, parent.id, { component: 'SVG', label, svg, styles: { ...place, width: px(box.width), height: px(box.height), ...styles } }, index).id;
  for (const n of nodes) deleteSubtree(tx, n.id);
  return id;
}

/**
 * Make one vector shape out of several layers (rectangles, ellipses, vectors and groups of them): their union, the
 * bottom one with the others cut out, what they all share, or all but where they overlap. It takes the look of the
 * top layer (of the bottom one when subtracting) and the originals go. Returns the new layer.
 */
export function combineShapes(tx: Transaction, ids: readonly string[], operation: CombineOperation, opts: { boxOf?: BoxOf } = {}): string {
  const { nodes, parent } = selected(tx, ids);
  const pieces = piecesOf(tx, nodes, IDENTITY, opts.boxOf);
  if (pieces.length < 2) throw new OpError('Select at least two shapes to combine');
  const paths = combineRegions(pieces.map(regionOf), operation);
  const bounds = pathBounds(paths);
  if (!bounds) throw new OpError(operation === 'intersect' ? 'These shapes don’t overlap: nothing would be left' : 'Nothing would be left of these shapes');
  const from = operation === 'subtract' ? pieces[0]! : pieces[pieces.length - 1]!;
  const paint = from.node.component === 'SVG' ? svgPaint(from) : boxPaint(from.node, from.box, from.matrix, 'fill');
  const pad = paint.line / 2;
  const [x, y] = [settle(bounds.x - pad), settle(bounds.y - pad)];
  const box = { x, y, width: Math.max(1, settle(bounds.x + bounds.width + pad - x)), height: Math.max(1, settle(bounds.y + bounds.height + pad - y)) };
  // The drawing's plane starts at its own corner, like every other one; a gradient moves along with it.
  const shift = translation(-x, -y);
  const defs = from.node.component === 'SVG' ? '' : boxPaint(from.node, from.box, multiply(shift, from.matrix), 'fill').defs;
  const inner = `${defs ? `<defs>${defs}</defs>` : ''}<path d="${formatPath(paths.map((p) => transformPath(p, shift)))}" fill-rule="evenodd" ${paint.attrs}/>`;
  return replaceWith(tx, nodes, parent, drawing({ ...box, x: 0, y: 0 }, inner), box, LABELS[operation], effectsOf(from.node.styles));
}

const BOX_LOOK = /^(background|border|outline|boxShadow|overflow|display|padding|gap|rowGap|columnGap|flexDirection|flexWrap|justifyContent|alignItems|alignContent)/;

/** A rectangle, ellipse or empty frame as a path with the same look, in the same place. */
function boxToVector(tx: Transaction, node: NodeRecord, box: Bounds): void {
  const border = boxBorder(node.styles);
  const paint = boxPaint(node, box, IDENTITY, 'fill');
  // CSS draws a border inside the box, SVG a line on both sides of its path.
  const outline = boxOutline(node.styles, box, border ? border.width / 2 : 0);
  const inner = `${paint.defs ? `<defs>${paint.defs}</defs>` : ''}<path d="${formatPath([outline])}" ${paint.attrs}/>`;
  tx.updateNode(node.id, (n) => {
    n.component = 'SVG';
    n.svg = drawing({ x: 0, y: 0, width: box.width, height: box.height }, inner);
    const effects = effectsOf(n.styles);
    for (const k of Object.keys(n.styles)) if (BOX_LOOK.test(k)) delete n.styles[k];
    Object.assign(n.styles, effects);
    n.styles.width ??= px(box.width);
    n.styles.height ??= px(box.height);
    delete n.layoutGuides;
  });
}

const FRAME_ATTRS = new Set(['width', 'height', 'viewbox', 'xmlns', 'xmlns:xlink', 'preserveaspectratio', 'x', 'y', 'id', 'class', 'style', 'version']);

/**
 * Turn layers into one vector layer with a path for each shape, every one keeping its own paint. A single
 * rectangle or ellipse becomes a path in place. Returns the vector layer.
 */
export function flattenLayers(tx: Transaction, ids: readonly string[], opts: { boxOf?: BoxOf } = {}): string {
  const { nodes, parent } = selected(tx, ids);
  const only = nodes.length === 1 ? nodes[0]! : null;
  if (only?.component === 'SVG') return only.id;
  if (only && (only.component === 'Rectangle' || (only.component === 'Frame' && !only.children.length))) {
    boxToVector(tx, only, boxIn(tx, only, opts.boxOf));
    return only.id;
  }
  const pieces = piecesOf(tx, nodes, IDENTITY, opts.boxOf);
  if (!pieces.length) throw new OpError('There are no shapes to flatten');
  const boxes = pieces.map((p) => boundsOfBox(p.matrix, { x: 0, y: 0, width: p.box.width, height: p.box.height }));
  const x = settle(Math.min(...boxes.map((b) => b.x)));
  const y = settle(Math.min(...boxes.map((b) => b.y)));
  const box = { x, y, width: settle(Math.max(...boxes.map((b) => b.x + b.width)) - x), height: settle(Math.max(...boxes.map((b) => b.y + b.height)) - y) };
  const shift = translation(-x, -y);
  let defs = '';
  const parts = pieces.map((p, i) => {
    const m = multiply(shift, p.matrix);
    const opacity = p.node.styles.opacity !== undefined && p.node.styles.opacity !== '1' ? ` opacity="${escape(p.node.styles.opacity)}"` : '';
    if (p.node.component === 'SVG') {
      const { attrs, inner } = splitSvgMarkup(scopeSvgIds(p.node.svg ?? '', `s${i}-`));
      const { view } = readVector(p.node.svg ?? '');
      const kept = Object.entries(attrs).filter(([k]) => !FRAME_ATTRS.has(k.toLowerCase())).map(([k, v]) => ` ${k}="${escape(v)}"`).join('');
      return `<g${kept}${opacity} transform="matrix(${multiply(m, viewMatrix(view, p.box.width, p.box.height)).map(n3).join(' ')})">${inner}</g>`;
    }
    const border = boxBorder(p.node.styles);
    const paint = boxPaint(p.node, p.box, m, `fill${i}`);
    defs += paint.defs;
    return `<path d="${formatPath([transformPath(boxOutline(p.node.styles, p.box, border ? border.width / 2 : 0), m)])}" ${paint.attrs}${opacity}/>`;
  });
  const inner = `${defs ? `<defs>${defs}</defs>` : ''}${parts.join('')}`;
  // Groups give the vector their own opacity and shadow; loose layers have none in common.
  const styles = only ? effectsOf(only.styles) : {};
  return replaceWith(tx, nodes, parent, drawing({ x: 0, y: 0, width: box.width, height: box.height }, inner), box, only?.labelIsModified ? only.label : LABELS.flatten, styles);
}

// ---- editing points -------------------------------------------------------------------------------------

/** What the shapes cover, lines included. */
function coverOf(shapes: ReadonlyArray<{ paths: SubPath[]; matrix: Matrix; paint: VectorShape['paint'] }>): { box: Bounds; line: number } | null {
  let out: Bounds | null = null;
  let widest = 0;
  for (const s of shapes) {
    const b = pathBounds(s.paths);
    if (!b) continue;
    const line = s.paint.stroke && s.paint.stroke !== 'none' ? ((parseFloat(s.paint['stroke-width'] ?? '1') || 0) * scaleOf(s.matrix)) / 2 : 0;
    widest = Math.max(widest, line);
    const [x1, y1, x2, y2] = [b.x - line, b.y - line, b.x + b.width + line, b.y + b.height + line];
    if (!out) out = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    else {
      const x = Math.min(out.x, x1);
      const y = Math.min(out.y, y1);
      out = { x, y, width: Math.max(out.x + out.width, x2) - x, height: Math.max(out.y + out.height, y2) - y };
    }
  }
  return out && { box: out, line: widest };
}

/** One side of the view after an edit: kept as close to the drawing as it was, or moved out of its way. */
function side(view: number, before: number, after: number, snug: number, out: 1 | -1, shrink: boolean): number {
  const margin = (view - before) * out;
  const past = (after - view) * out > 0;
  if (Math.abs(margin) <= snug && (shrink || past)) return after + margin * out;
  return past ? after : view;
}

/**
 * Give shapes of a vector layer other outlines, in the drawing's own coordinates (its viewBox). The layer's box
 * follows what is drawn while everything else stays put on screen. A shape without points goes; when nothing is
 * left, so does the layer (then this returns false).
 */
export function editVector(tx: Transaction, id: string, edits: readonly VectorEdit[], opts: { box?: Bounds | null } = {}): boolean {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: ${id}`);
  if (node.component !== 'SVG') throw new OpError(`"${displayName(node)}" is a ${node.component}, not a vector layer: flatten it first`);
  const markup = node.svg ?? '';
  const before = readVector(markup);
  for (const e of edits) if (!before.shapes.some((s) => s.index === e.index)) throw new OpError(`"${displayName(node)}" has no shape ${e.index} with points`);
  const kept = edits.map((e) => ({ index: e.index, paths: e.paths.filter((p) => p.points.length > 1) }));
  const after = before.shapes.map((s) => ({ ...s, paths: kept.find((e) => e.index === s.index)?.paths ?? s.paths })).filter((s) => s.paths.length);
  if (!after.length && !before.others) {
    deleteSubtree(tx, id);
    return false;
  }

  const { view } = before;
  const parent = node.parentId ? tx.getNode(node.parentId) : undefined;
  const placed = isPositioned(node, parent);
  const was = coverOf(before.shapes);
  const now = coverOf(after);
  let fitted: Bounds | undefined;
  if (view && was && now) {
    const snug = 1 + was.line;
    // A layer in a layout keeps its size unless the drawing outgrows it: its neighbours would move.
    const s = (v: number, b: number, a: number, out: 1 | -1) => side(v, b, a, snug, out, placed);
    const x = s(view.x, was.box.x, now.box.x, -1);
    const y = s(view.y, was.box.y, now.box.y, -1);
    const right = s(view.x + view.width, was.box.x + was.box.width, now.box.x + now.box.width, 1);
    const bottom = s(view.y + view.height, was.box.y + was.box.height, now.box.y + now.box.height, 1);
    const next = { x, y, width: Math.max(0.01, right - x), height: Math.max(0.01, bottom - y) };
    if (Math.abs(next.x - view.x) + Math.abs(next.y - view.y) + Math.abs(next.width - view.width) + Math.abs(next.height - view.height) > 0.002) fitted = next;
  }

  let styles: StyleMap | null = null;
  if (fitted) {
    const width = pxValue(node.styles.width) ?? opts.box?.width ?? view!.width;
    const height = pxValue(node.styles.height) ?? opts.box?.height ?? view!.height;
    const to = boundsOfBox(viewMatrix(view, width, height), fitted);
    styles = { width: px(to.width), height: px(to.height) };
    if (placed) {
      // Turned and flipped layers turn around their middle, and the middle moves with the box.
      const [a, b, c, d] = layerMatrix(node.styles, { width, height });
      const mid = { x: width / 2 - to.x - to.width / 2, y: height / 2 - to.y - to.height / 2 };
      const turned = apply([a, b, c, d, 0, 0], mid);
      const left = pxValue(node.styles.left) ?? (node.styles.right === undefined ? 0 : (opts.box?.x ?? 0));
      const top = pxValue(node.styles.top) ?? (node.styles.bottom === undefined ? 0 : (opts.box?.y ?? 0));
      styles.left = px(left + to.x + mid.x - turned.x);
      styles.top = px(top + to.y + mid.y - turned.y);
    }
  }
  tx.updateNode(id, (n) => {
    n.svg = writeVector(markup, kept, fitted);
    if (!styles) return;
    Object.assign(n.styles, styles);
    if (placed) {
      delete n.styles.right;
      delete n.styles.bottom;
    }
  });
  return true;
}
