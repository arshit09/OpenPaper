import type { Element } from 'domhandler';
import { OpError } from '../model/ops.ts';
import { displayName } from '../model/labels.ts';
import type { Transaction } from '../model/transaction.ts';
import { drawnShapes, renderDrawn, type DrawnShape } from '../vector/svg.ts';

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

/** Shapes that have an inside only on paper: a fill never shows on them. */
const OPEN = new Set(['line']);

const filled = (s: DrawnShape) => s.paint.fill !== 'none' && !OPEN.has(s.el.name.toLowerCase());
const stroked = (s: DrawnShape) => s.paint.stroke !== 'none';

export function readSvgPaint(markup: string): SvgPaint {
  const { shapes } = drawnShapes(markup);
  const line = shapes.find(stroked);
  const width = line ? parseFloat(line.paint['stroke-width'] ?? '1') : NaN;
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
  const { nodes, root, shapes } = drawnShapes(markup);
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
  return renderDrawn(nodes);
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
