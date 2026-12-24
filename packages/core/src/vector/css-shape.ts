import { splitTop } from '../animation/keyframes.ts';
import { parseLength, pxValue, type StyleMap } from '../styles/css.ts';
import { apply, around, IDENTITY, multiply, parseAngle, parseTransform, scaling, translation, type Matrix, type Vec } from './matrix.ts';
import { boxPath, type CornerRadii, type SubPath } from './path.ts';

/** Rectangles, ellipses and frames as shapes: the outline CSS gives their box, and their paint as SVG has it. */

export interface Size {
  width: number;
  height: number;
}

const amount = (value: string | undefined, whole: number): number => {
  const l = parseLength(value);
  return !l ? 0 : l.unit === '%' ? (l.value / 100) * whole : l.value;
};

export function cornerRadii(styles: StyleMap, box: Size): CornerRadii {
  const [across = '', down] = (styles.borderRadius ?? '').split('/').map((s) => s.trim());
  // CSS repeats missing corners from the opposite one.
  const four = (list: string) => {
    const v = list.split(/\s+/).filter(Boolean);
    return [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];
  };
  const xs = four(across);
  const ys = four(down ?? across);
  return ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'].map((k, i) => {
    const own = styles[k]?.trim().split(/\s+/);
    return { x: amount(own?.[0] ?? xs[i], box.width), y: amount(own?.[1] ?? own?.[0] ?? ys[i], box.height) };
  }) as unknown as CornerRadii;
}

/** How a layer is turned, flipped and stretched on the spot, around the point CSS does it (its box starts at 0,0). */
export function layerMatrix(styles: StyleMap, box: Size): Matrix {
  let m: Matrix = IDENTITY;
  const [tx, ty] = (styles.translate ?? '').split(/\s+/);
  if (tx && tx !== 'none') m = multiply(m, translation(amount(tx, box.width), amount(ty, box.height)));
  const turn = parseAngle((styles.rotate ?? '').replace(/^z\s+/i, ''));
  if (turn) m = multiply(m, parseTransform(`rotate(${turn}deg)`)!);
  const scale = (styles.scale ?? '').split(/\s+/).map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v)));
  if (Number.isFinite(scale[0])) m = multiply(m, scaling(scale[0]!, Number.isFinite(scale[1]) ? scale[1]! : scale[0]!));
  m = multiply(m, parseTransform(styles.transform, box) ?? IDENTITY);
  if (m === IDENTITY) return m;
  const words: Record<string, string> = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };
  let origin = (styles.transformOrigin ?? '').split(/\s+/).filter(Boolean);
  if (/^(top|bottom)$/.test(origin[0] ?? '') || /^(left|right)$/.test(origin[1] ?? '')) origin = [origin[1] ?? 'center', origin[0]!];
  const at = (v: string | undefined, whole: number) => amount(words[v ?? 'center'] ?? v, whole);
  return around(m, { x: at(origin[0], box.width), y: at(origin[1], box.height) });
}

/** What fills a layer's box: one colour or straight gradient, nothing, or something a vector can't hold (`other`). */
export type BoxFill = { kind: 'none' } | { kind: 'color'; color: string } | { kind: 'gradient'; from: Vec; to: Vec; stops: Array<{ at: number; color: string }> } | { kind: 'other' };

const SIDES: Record<string, Vec> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };

function linearGradient(value: string, box: Size): BoxFill {
  const parts = splitTop(value, ',').map((p) => p.trim());
  let dir: Vec = SIDES.bottom!;
  const angle = parseAngle(parts[0] ?? '');
  if (angle !== null) dir = { x: Math.sin((angle * Math.PI) / 180), y: -Math.cos((angle * Math.PI) / 180) };
  const to = /^to\s+(\w+)(?:\s+(\w+))?$/i.exec(parts[0] ?? '');
  if (to) {
    const a = SIDES[to[1]!.toLowerCase()];
    const b = to[2] ? SIDES[to[2].toLowerCase()] : undefined;
    if (!a) return { kind: 'other' };
    // Toward a corner, the middle colour runs through the two other corners.
    if (b) {
      const corner = { x: (a.x + b.x) * box.height, y: (a.y + b.y) * box.width };
      const len = Math.hypot(corner.x, corner.y) || 1;
      dir = { x: corner.x / len, y: corner.y / len };
    } else dir = a;
  }
  if (angle !== null || to) parts.shift();
  const length = Math.abs(box.width * dir.x) + Math.abs(box.height * dir.y);
  const stops: Array<{ at: number | null; color: string }> = [];
  for (const part of parts) {
    const words = splitTop(part, ' ').filter(Boolean);
    const places: number[] = [];
    while (words.length > 1) {
      const l = parseLength(words[words.length - 1]);
      if (!l || (l.unit !== '%' && l.unit !== 'px')) break;
      places.unshift(l.unit === '%' ? l.value / 100 : length ? l.value / length : 0);
      words.pop();
    }
    const color = words.join(' ');
    // A place without a colour, or a mixing instruction, has no counterpart in SVG.
    if (!color || parseLength(color) || /^in\s/i.test(color)) return { kind: 'other' };
    if (!places.length) stops.push({ at: null, color });
    for (const at of places) stops.push({ at, color });
  }
  if (stops.length < 2) return { kind: 'other' };
  stops[0]!.at ??= 0;
  stops[stops.length - 1]!.at ??= 1;
  for (let i = 1; i < stops.length; i++) {
    if (stops[i]!.at !== null) continue;
    let next = i;
    while (stops[next]!.at === null) next++;
    const from = stops[i - 1]!.at!;
    stops[i]!.at = from + (stops[next]!.at! - from) / (next - i + 1);
  }
  const middle = { x: box.width / 2, y: box.height / 2 };
  const reach = (k: 1 | -1) => ({ x: middle.x + (k * dir.x * length) / 2, y: middle.y + (k * dir.y * length) / 2 });
  return { kind: 'gradient', from: reach(-1), to: reach(1), stops: stops.map((s) => ({ at: s.at!, color: s.color })) };
}

export function boxFill(styles: StyleMap, box: Size): BoxFill {
  const image = [styles.background, styles.backgroundImage].find((v) => v && /url\(|gradient\(/i.test(v));
  if (image) {
    const layers = splitTop(image, ',').filter((l) => l.trim());
    const gradient = /^linear-gradient\((.*)\)$/is.exec(image.trim());
    if (layers.length !== 1 || !gradient || styles.backgroundSize || styles.backgroundClip) return { kind: 'other' };
    return linearGradient(gradient[1]!, box);
  }
  const color = styles.backgroundColor ?? styles.background;
  return !color || color === 'none' || color === 'transparent' ? { kind: 'none' } : { kind: 'color', color };
}

/** A border that is the same on every side. */
export function boxBorder(styles: StyleMap): { width: number; color: string; dash: 'dashed' | 'dotted' | null } | null {
  const words = splitTop(styles.border ?? '', ' ').filter(Boolean);
  const isStyle = (w: string) => /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i.test(w);
  const isWidth = (w: string) => parseLength(w) !== null;
  const style = (styles.borderStyle ?? words.find(isStyle) ?? 'none').toLowerCase();
  const width = pxValue(styles.borderWidth ?? words.find(isWidth) ?? '3px') ?? 0;
  if (style === 'none' || style === 'hidden' || width <= 0) return null;
  return { width, color: styles.borderColor ?? words.find((w) => !isStyle(w) && !isWidth(w)) ?? 'currentColor', dash: style === 'dashed' || style === 'dotted' ? style : null };
}

/** Outside shadows as a filter, which follows a shape's outline where `box-shadow` follows the box. */
export function shadowFilter(value: string | undefined): string | null {
  const out: string[] = [];
  for (const shadow of splitTop(value ?? '', ',')) {
    const words = splitTop(shadow.trim(), ' ').filter(Boolean);
    if (!words.length || words[0] === 'none' || words.includes('inset')) continue;
    const lengths = words.filter((w) => parseLength(w) !== null);
    const color = words.find((w) => parseLength(w) === null) ?? '';
    const [x = '0px', y = '0px', blur = 0] = lengths;
    // A blur radius is twice the deviation `drop-shadow` takes, as browsers draw them.
    out.push(`drop-shadow(${[x, y, `${(pxValue(String(blur)) ?? 0) / 2}px`, color].filter(Boolean).join(' ')})`);
  }
  return out.length ? out.join(' ') : null;
}

/** The outline of a layer's box in its own coordinates; `inset`: that far inside it, as a border's middle runs. */
export function boxOutline(styles: StyleMap, box: Size, inset = 0): SubPath {
  const radii = cornerRadii(styles, box).map((r) => ({ x: Math.max(0, r.x - inset), y: Math.max(0, r.y - inset) })) as unknown as CornerRadii;
  return boxPath(inset, inset, Math.max(0, box.width - inset * 2), Math.max(0, box.height - inset * 2), radii);
}

const n3 = (n: number) => String(Math.round(n * 1000) / 1000 || 0);
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** SVG attributes that paint a shape like a box fill, and the definitions they use. */
export function svgFill(fill: BoxFill, matrix: Matrix, id: string): { attr: string; defs: string } {
  if (fill.kind === 'color') return { attr: escape(fill.color), defs: '' };
  if (fill.kind !== 'gradient') return { attr: 'none', defs: '' };
  const a = apply(matrix, fill.from);
  const b = apply(matrix, fill.to);
  const stops = fill.stops.map((s) => `<stop offset="${n3(s.at)}" stop-color="${escape(s.color)}"/>`).join('');
  return { attr: `url(#${id})`, defs: `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n3(a.x)}" y1="${n3(a.y)}" x2="${n3(b.x)}" y2="${n3(b.y)}">${stops}</linearGradient>` };
}
