/** Geometry of the selection's handles: resizing rotated and grouped layers, scaling, rotating, corner radii. Pure. */
import type { Box } from './canvas-math.ts';

export interface Vec {
  x: number;
  y: number;
}

const RAD = Math.PI / 180;

export function rotate(p: Vec, degrees: number): Vec {
  if (!degrees) return p;
  const c = Math.cos(degrees * RAD);
  const s = Math.sin(degrees * RAD);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** Degrees in (-180, 180], without a -0. */
export function normalizeAngle(degrees: number): number {
  const a = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return (a === -180 ? 180 : a) || 0;
}

const toDegrees = (n: string, unit: string) => Number(n) * (unit === 'rad' ? 1 / RAD : unit === 'turn' ? 360 : unit === 'grad' ? 0.9 : 1);
const ANGLE = /(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)(deg|rad|turn|grad)/i;

/** How far a layer's own styles turn it (`rotate`, and `rotate()` in `transform`). */
export function rotationOf(styles: { rotate?: string; transform?: string }): number {
  const own = ANGLE.exec(styles.rotate ?? '');
  let total = own ? toDegrees(own[1]!, own[2]!.toLowerCase()) : 0;
  for (const m of (styles.transform ?? '').matchAll(/\brotate(?:Z)?\(([^)]*)\)/gi)) {
    const a = ANGLE.exec(m[1]!);
    if (a) total += toDegrees(a[1]!, a[2]!.toLowerCase());
  }
  return normalizeAngle(total);
}

/** Which way a handle pulls: 1 right/down, -1 left/up, 0 not along that axis. */
export function handleDirection(handle: string): { sx: number; sy: number } {
  return { sx: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0, sy: handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0 };
}

/**
 * Size of a box after dragging a handle by `d` (in the box's own axes). `keepRatio` keeps the proportions;
 * `fromCenter` moves both sides. Never smaller than 1px.
 */
export function resizeSize(size: { width: number; height: number }, sx: number, sy: number, d: Vec, opts: { keepRatio?: boolean; fromCenter?: boolean }): { width: number; height: number } {
  const k = opts.fromCenter ? 2 : 1;
  let width = size.width + sx * d.x * k;
  let height = size.height + sy * d.y * k;
  if (opts.keepRatio && size.width > 0 && size.height > 0) {
    const ratio = size.width / size.height;
    if (sx && sy) {
      if (Math.abs(width - size.width) > Math.abs(height - size.height) * ratio) height = width / ratio;
      else width = height * ratio;
    } else if (sx) height = width / ratio;
    else width = height * ratio;
  }
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

/**
 * How far a layer's left/top move when it goes from one size to another with the side opposite the handle held
 * still on screen. `angle` is the layer's own rotation, about its middle.
 */
export function resizeOffset(from: { width: number; height: number }, to: { width: number; height: number }, sx: number, sy: number, angle: number, fromCenter: boolean): Vec {
  const dw = to.width - from.width;
  const dh = to.height - from.height;
  const c = fromCenter ? { x: 0, y: 0 } : rotate({ x: (sx * dw) / 2, y: (sy * dh) / 2 }, angle);
  return { x: c.x - dw / 2, y: c.y - dh / 2 };
}

/** The box a group of layers is dragged to by one of its handles. */
export function resizeGroupBox(box: Box, sx: number, sy: number, d: Vec, opts: { keepRatio?: boolean; fromCenter?: boolean }): Box {
  const size = resizeSize(box, sx, sy, d, opts);
  const x = opts.fromCenter ? box.x + (box.width - size.width) / 2 : sx < 0 ? box.x + box.width - size.width : box.x;
  const y = opts.fromCenter ? box.y + (box.height - size.height) / 2 : sy < 0 ? box.y + box.height - size.height : box.y;
  return { x, y, ...size };
}

/** Where a box inside a group goes when the group's box changes. */
export function placeInGroup(item: Box, from: Box, to: Box): Box {
  const fx = from.width ? to.width / from.width : 1;
  const fy = from.height ? to.height / from.height : 1;
  return { x: to.x + (item.x - from.x) * fx, y: to.y + (item.y - from.y) * fy, width: Math.max(1, item.width * fx), height: Math.max(1, item.height * fy) };
}

/** Turn between two pointer positions around `center`; `step` snaps the resulting angle (`from` + turn). */
export function turnBetween(center: Vec, a: Vec, b: Vec, from: number, step: number | null): number {
  let turn = normalizeAngle((Math.atan2(b.y - center.y, b.x - center.x) - Math.atan2(a.y - center.y, a.x - center.x)) / RAD);
  if (step) turn = Math.round((from + turn) / step) * step - from;
  return normalizeAngle(Math.round(turn));
}

/** A box's middle after turning it around `center`. */
export function turnAround(p: Vec, center: Vec, degrees: number): Vec {
  const r = rotate({ x: p.x - center.x, y: p.y - center.y }, degrees);
  return { x: center.x + r.x, y: center.y + r.y };
}

export type Radii = [number, number, number, number];

/** Corner radii in px (top-left, top-right, bottom-right, bottom-left), or null for %, tokens and elliptical corners. */
export function parseRadii(styles: Record<string, string | undefined>): Radii | null {
  const one = (v: string | undefined): number | null => {
    if (v === undefined || v === '') return 0;
    const m = /^\s*(\d*\.?\d+)(px)?\s*$/.exec(v);
    return m && (m[2] || Number(m[1]) === 0) ? Number(m[1]) : null;
  };
  let all: Array<number | null> = [0, 0, 0, 0];
  if (styles.borderRadius) {
    const parts = styles.borderRadius.trim().split(/\s+/).map(one);
    if (styles.borderRadius.includes('/') || parts.length > 4) return null;
    const [a, b = a, c = a, d = b] = parts as [number | null, ...Array<number | null>];
    all = [a, b!, c!, d!];
  }
  ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'].forEach((k, i) => {
    if (styles[k] !== undefined) all[i] = one(styles[k]);
  });
  return all.every((n) => n !== null) ? (all as Radii) : null;
}

export function formatRadii(r: Radii): string {
  const px = (n: number) => `${Math.round(n)}px`;
  return r.every((n) => Math.round(n) === Math.round(r[0])) ? px(r[0]) : r.map(px).join(' ');
}
