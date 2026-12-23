/** SVG drawings behind the line, arrow, polygon, star and pen tools. Pure. */

export interface Vec {
  x: number;
  y: number;
}

export interface Drawing {
  svg: string;
  /** Where it goes, in the coordinates its points were given in. */
  box: { x: number; y: number; width: number; height: number };
}

const f = (n: number) => String(Math.round(n * 100) / 100 || 0);

function markup(width: number, height: number, inner: string, stretch: boolean): string {
  // `none`: the shape follows the layer's box when it is resized; the line keeps its width either way.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${f(width)}" height="${f(height)}" viewBox="0 0 ${f(width)} ${f(height)}"${stretch ? ' preserveAspectRatio="none"' : ''} fill="none">${inner}</svg>`;
}

export const LINE_COLOR = '#111111';
export const SHAPE_FILL = '#D9D9D9';

/** Direction of a drag snapped to 45° steps, keeping its length along that direction. */
export function snapDirection(from: Vec, to: Vec): Vec {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const length = Math.hypot(dx, dy);
  return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}

export function lineDrawing(a: Vec, b: Vec, opts: { arrow?: boolean; width?: number; color?: string } = {}): Drawing {
  const width = opts.width ?? 2;
  const color = opts.color ?? LINE_COLOR;
  const head = opts.arrow ? Math.max(8, width * 5) : 0;
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const wing = (side: 1 | -1): Vec => ({ x: b.x - head * Math.cos(angle + (side * Math.PI) / 6), y: b.y - head * Math.sin(angle + (side * Math.PI) / 6) });
  const points = opts.arrow ? [a, b, wing(1), wing(-1)] : [a, b];
  const pad = width / 2;
  const x = Math.floor(Math.min(...points.map((p) => p.x)) - pad);
  const y = Math.floor(Math.min(...points.map((p) => p.y)) - pad);
  const w = Math.max(1, Math.ceil(Math.max(...points.map((p) => p.x)) + pad) - x);
  const h = Math.max(1, Math.ceil(Math.max(...points.map((p) => p.y)) + pad) - y);
  const at = (p: Vec) => `${f(p.x - x)} ${f(p.y - y)}`;
  const d = `M${at(a)}L${at(b)}${opts.arrow ? `M${at(wing(1))}L${at(b)}L${at(wing(-1))}` : ''}`;
  const inner = `<path d="${d}" stroke="${color}" stroke-width="${f(width)}" stroke-linecap="round" stroke-linejoin="round"${opts.arrow ? '' : ' vector-effect="non-scaling-stroke"'}/>`;
  return { svg: markup(w, h, inner, !opts.arrow), box: { x, y, width: w, height: h } };
}

/** Corners of a regular polygon, or of a star when `inner` (0–1) is given, filling a box. */
export function polygonPoints(width: number, height: number, sides: number, inner?: number): Vec[] {
  const n = inner === undefined ? sides : sides * 2;
  const unit = Array.from({ length: n }, (_, i) => {
    const r = inner !== undefined && i % 2 ? inner : 1;
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  // Its own extent, not the circle around it, fills the box: a triangle reaches the bottom edge.
  const xs = unit.map((p) => p.x);
  const ys = unit.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return unit.map((p) => ({ x: ((p.x - x0) / (x1 - x0)) * width, y: ((p.y - y0) / (y1 - y0)) * height }));
}

export function polygonSvg(width: number, height: number, sides: number, inner?: number): string {
  const points = polygonPoints(width, height, sides, inner).map((p) => `${f(p.x)},${f(p.y)}`).join(' ');
  return markup(width, height, `<polygon points="${points}" fill="${SHAPE_FILL}"/>`, true);
}

/** A pen point: its position, and the handle dragged out of it (mirrored on the way in). */
export interface PenPoint extends Vec {
  handle?: Vec;
}

export function penPath(points: readonly PenPoint[], closed: boolean): string {
  if (!points.length) return '';
  const at = (p: Vec) => `${f(p.x)} ${f(p.y)}`;
  const part = (a: PenPoint, b: PenPoint) => {
    if (!a.handle && !b.handle) return `L${at(b)}`;
    const out = a.handle ? { x: a.x + a.handle.x, y: a.y + a.handle.y } : a;
    const into = b.handle ? { x: b.x - b.handle.x, y: b.y - b.handle.y } : b;
    return `C${at(out)} ${at(into)} ${at(b)}`;
  };
  let d = `M${at(points[0]!)}`;
  for (let i = 1; i < points.length; i++) d += part(points[i - 1]!, points[i]!);
  if (closed && points.length > 1) d += `${part(points[points.length - 1]!, points[0]!)}Z`;
  return d;
}

/** Extremes of a cubic along one axis, so the drawing's box holds the whole curve. */
function curveRange(a: number, b: number, c: number, d: number): [number, number] {
  const at = (t: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
  const A = -a + 3 * b - 3 * c + d;
  const B = 2 * (a - 2 * b + c);
  const C = b - a;
  const roots = Math.abs(A) < 1e-9 ? (Math.abs(B) < 1e-9 ? [] : [-C / B]) : B * B - 4 * A * C < 0 ? [] : [1, -1].map((s) => (-B + s * Math.sqrt(B * B - 4 * A * C)) / (2 * A));
  const values = [a, d, ...roots.filter((t) => t > 0 && t < 1).map(at)];
  return [Math.min(...values), Math.max(...values)];
}

export function penDrawing(points: readonly PenPoint[], closed: boolean, opts: { width?: number; color?: string } = {}): Drawing | null {
  if (points.length < 2) return null;
  const width = opts.width ?? 2;
  const pairs = points.slice(1).map((p, i) => [points[i]!, p] as const);
  if (closed) pairs.push([points[points.length - 1]!, points[0]!]);
  const range = (k: 'x' | 'y') => {
    const all = pairs.map(([a, b]) => curveRange(a[k], a[k] + (a.handle?.[k] ?? 0), b[k] - (b.handle?.[k] ?? 0), b[k]));
    return [Math.min(...all.map((r) => r[0])), Math.max(...all.map((r) => r[1]))] as const;
  };
  const [x0, x1] = range('x');
  const [y0, y1] = range('y');
  const x = Math.floor(x0 - width / 2);
  const y = Math.floor(y0 - width / 2);
  const w = Math.max(1, Math.ceil(x1 + width / 2) - x);
  const h = Math.max(1, Math.ceil(y1 + width / 2) - y);
  const d = penPath(points.map((p) => ({ ...p, x: p.x - x, y: p.y - y })), closed);
  const inner = `<path d="${d}" fill="${closed ? SHAPE_FILL : 'none'}" stroke="${opts.color ?? LINE_COLOR}" stroke-width="${f(width)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return { svg: markup(w, h, inner, false), box: { x, y, width: w, height: h } };
}
