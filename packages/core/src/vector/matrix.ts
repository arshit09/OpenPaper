/** 2D affine transforms, as SVG and CSS write them: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export interface Vec {
  x: number;
  y: number;
}

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: what `n` makes of a point goes through `m`. */
export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Matrix, p: Vec): Vec {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** null when the transform flattens everything onto a line. */
export function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

export const translation = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
export const scaling = (x: number, y = x): Matrix => [x, 0, 0, y, 0, 0];
export function rotation(degrees: number): Matrix {
  const r = (degrees * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
}

/** `m` around a point other than the origin. */
export const around = (m: Matrix, p: Vec): Matrix => multiply(multiply(translation(p.x, p.y), m), translation(-p.x, -p.y));

const ANGLE: Record<string, number> = { deg: 1, rad: 180 / Math.PI, turn: 360, grad: 0.9 };

/** A CSS angle in degrees (a bare number counts as degrees, as in SVG). */
export function parseAngle(value: string): number | null {
  const m = /^\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(deg|rad|turn|grad)?\s*$/i.exec(value);
  return m ? Number(m[1]) * (ANGLE[(m[2] ?? 'deg').toLowerCase()] ?? 1) : null;
}

/**
 * An SVG `transform` attribute or a CSS `transform` value. `size`: what percentages in `translate()` count from.
 * null when it has something that isn't a flat transform (`perspective()`, `rotateX()`…).
 */
export function parseTransform(value: string | undefined, size: { width: number; height: number } = { width: 0, height: 0 }): Matrix | null {
  let out: Matrix = IDENTITY;
  if (!value || value.trim() === 'none') return out;
  const length = (v: string | undefined, whole: number) => (v === undefined ? 0 : v.trim().endsWith('%') ? (parseFloat(v) / 100) * whole : parseFloat(v));
  for (const m of value.matchAll(/([a-z]+[a-z0-9]*)\s*\(([^)]*)\)/gi)) {
    const name = m[1]!.toLowerCase();
    const args = m[2]!.split(/[\s,]+/).filter(Boolean);
    const n = args.map((a) => parseFloat(a));
    let step: Matrix;
    if (name === 'matrix' && n.length === 6) step = n as unknown as Matrix;
    else if (name === 'translate') step = translation(length(args[0], size.width), length(args[1], size.height));
    else if (name === 'translatex') step = translation(length(args[0], size.width), 0);
    else if (name === 'translatey') step = translation(0, length(args[0], size.height));
    else if (name === 'scale') step = scaling(n[0]!, n[1] ?? n[0]!);
    else if (name === 'scalex') step = scaling(n[0]!, 1);
    else if (name === 'scaley') step = scaling(1, n[0]!);
    else if (name === 'rotate' || name === 'rotatez') {
      const turn = rotation(parseAngle(args[0] ?? '') ?? 0);
      step = n.length === 3 ? around(turn, { x: n[1]!, y: n[2]! }) : turn;
    } else if (name === 'skewx') step = [1, 0, Math.tan(((parseAngle(args[0] ?? '') ?? 0) * Math.PI) / 180), 1, 0, 0];
    else if (name === 'skewy') step = [1, Math.tan(((parseAngle(args[0] ?? '') ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    else return null;
    if (step.some((x) => !Number.isFinite(x))) return null;
    out = multiply(out, step);
  }
  return out;
}
