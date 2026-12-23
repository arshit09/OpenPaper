import { parseDocument } from 'htmlparser2';
import render from 'dom-serializer';
import { Element, type ChildNode } from 'domhandler';
import { OpError } from '../model/ops.ts';
import { displayName } from '../model/labels.ts';
import type { Transaction } from '../model/transaction.ts';

/** Colours and line width of a vector layer. They live in its markup, not in CSS on the layer. */

export interface SvgPaint {
  /** Colour of the filled shapes; null when nothing in the drawing is filled. */
  fill: string | null;
  /** Colour of the lines; null when nothing has a stroke. */
  stroke: string | null;
  strokeWidth: number | null;
}

/** `null` takes the fill or the stroke off. */
export interface SvgPaintPatch {
  fill?: string | null;
  stroke?: string | null;
  strokeWidth?: number;
}

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'use']);
/** Drawings used by others (masks, clips, gradients): their colours mean something else. */
const DEFINITIONS = new Set(['defs', 'mask', 'clippath', 'lineargradient', 'radialgradient', 'pattern', 'marker', 'symbol', 'filter']);
/** Shapes that have an inside only on paper: a fill never shows on them. */
const OPEN = new Set(['line']);

type Paint = { fill: string; stroke: string; width: string };

function declared(el: Element, prop: string): string | undefined {
  const inStyle = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(el.attribs.style ?? '')?.[1]?.trim();
  return inStyle ?? el.attribs[prop];
}

/** Every drawn shape with the paint it ends up with (paint is inherited from groups and the root). */
function shapesOf(markup: string): { nodes: ChildNode[]; root: Element | undefined; shapes: Array<{ el: Element; paint: Paint }> } {
  const nodes = parseDocument(markup, { xmlMode: true, recognizeSelfClosing: true }).children;
  const shapes: Array<{ el: Element; paint: Paint }> = [];
  const walk = (list: ChildNode[], outer: Paint) => {
    for (const el of list) {
      if (!(el instanceof Element)) continue;
      const name = el.name.toLowerCase();
      if (DEFINITIONS.has(name)) continue;
      const paint = { fill: declared(el, 'fill') ?? outer.fill, stroke: declared(el, 'stroke') ?? outer.stroke, width: declared(el, 'stroke-width') ?? outer.width };
      if (SHAPES.has(name)) shapes.push({ el, paint });
      walk(el.children, paint);
    }
  };
  walk(nodes, { fill: '#000000', stroke: 'none', width: '1' });
  return { nodes, root: nodes.find((n): n is Element => n instanceof Element), shapes };
}

const filled = (s: { el: Element; paint: Paint }) => s.paint.fill !== 'none' && !OPEN.has(s.el.name.toLowerCase());
const stroked = (s: { paint: Paint }) => s.paint.stroke !== 'none';

export function readSvgPaint(markup: string): SvgPaint {
  const { shapes } = shapesOf(markup);
  const line = shapes.find(stroked);
  const width = line ? parseFloat(line.paint.width) : NaN;
  return { fill: shapes.find(filled)?.paint.fill ?? null, stroke: line?.paint.stroke ?? null, strokeWidth: Number.isFinite(width) ? width : null };
}

function setPaint(el: Element, prop: string, value: string): void {
  // The attribute alone would lose to the same property in the element's style.
  if (el.attribs.style) {
    const rest = el.attribs.style
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d && d.slice(0, d.indexOf(':')).trim().toLowerCase() !== prop);
    if (rest.length) el.attribs.style = rest.join('; ');
    else delete el.attribs.style;
  }
  el.attribs[prop] = value;
}

/**
 * Markup with new colours. A new fill goes to the shapes that are filled (all closed ones when none is), and a
 * new stroke to the ones with a stroke, so an icon's outline doesn't turn into a blob.
 */
export function paintSvg(markup: string, patch: SvgPaintPatch): string {
  const { nodes, root, shapes } = shapesOf(markup);
  if (!root) return markup;
  if (patch.fill !== undefined) {
    const targets = shapes.some(filled) ? shapes.filter(filled) : shapes.filter((s) => !OPEN.has(s.el.name.toLowerCase()));
    for (const s of targets) setPaint(s.el, 'fill', patch.fill ?? 'none');
  }
  if (patch.stroke !== undefined) {
    const targets = shapes.some(stroked) ? shapes.filter(stroked) : shapes;
    for (const s of targets) setPaint(s.el, 'stroke', patch.stroke ?? 'none');
  }
  if (patch.strokeWidth !== undefined) {
    const width = String(Math.max(0, Math.round(patch.strokeWidth * 100) / 100));
    const targets = patch.stroke ? shapes : shapes.filter(stroked);
    for (const s of targets) setPaint(s.el, 'stroke-width', width);
  }
  return render(nodes, { xmlMode: true, selfClosingTags: true });
}

const PAINT = /^[^<>"'`;{}]{1,200}$/;

/** Recolour vector layers. */
export function setSvgPaint(tx: Transaction, id: string, patch: SvgPaintPatch): void {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: ${id}`);
  if (node.component !== 'SVG') throw new OpError(`"${displayName(node)}" is a ${node.component}, not a vector layer`);
  for (const value of [patch.fill, patch.stroke]) if (value && !PAINT.test(value)) throw new OpError(`"${value}" isn't a color`);
  tx.updateNode(id, (n) => {
    n.svg = paintSvg(n.svg ?? '<svg xmlns="http://www.w3.org/2000/svg"></svg>', patch);
  });
}
