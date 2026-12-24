import { describe, expect, it } from 'vitest';
import { combineRegions, type Region } from './combine.ts';
import { apply, invert, multiply, parseTransform } from './matrix.ts';
import { boxPath, ellipsePath, formatPath, isSmooth, nearestOn, parsePath, pathBounds, segmentAt, segmentCount, smoothPoint, splitSegment, type SubPath } from './path.ts';
import { readVector, viewMatrix, writeVector } from './svg.ts';

const near = (n: number) => expect.closeTo(n, 2);
const region = (...paths: SubPath[]): Region => ({ paths, rule: 'nonzero' });

/** Area by summing thin slices of the outline (even-odd). */
function area(paths: SubPath[]): number {
  let sum = 0;
  for (const p of paths) {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < segmentCount(p); i++) {
      const s = segmentAt(p, i);
      for (let k = 0; k < 200; k++) {
        const t = k / 200;
        const u = 1 - t;
        const at = (a: number, b: number, c: number, d: number) => (s.curved ? u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d : a + (d - a) * t);
        pts.push({ x: at(s.from.x, s.c1.x, s.c2.x, s.to.x), y: at(s.from.y, s.c1.y, s.c2.y, s.to.y) });
      }
    }
    sum += pts.reduce((acc, a, i) => acc + a.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * a.y, 0) / 2;
  }
  return Math.abs(sum);
}

describe('paths', () => {
  it('reads every command, relative and absolute', () => {
    expect(formatPath(parsePath('M10 10h20v20H10z'))).toBe('M10 10L30 10L30 30L10 30Z');
    expect(formatPath(parsePath('m10,10 20,0 0,20'))).toBe('M10 10L30 10L30 30');
    expect(formatPath(parsePath('M0 0C0 10 10 10 10 0S20-10 20 0'))).toBe('M0 0C0 10 10 10 10 0C10 -10 20 -10 20 0');
    expect(formatPath(parsePath('M0 0Q5 10 10 0T20 0'))).toBe('M0 0C3.333 6.667 6.667 6.667 10 0C13.333 -6.667 16.667 -6.667 20 0');
    expect(formatPath(parsePath('M.5.5l1-1e0'))).toBe('M0.5 0.5L1.5 -0.5');
  });

  it('starts a new path after closing one, where it closed', () => {
    const paths = parsePath('M0 0h10v10zl-5-5h5');
    expect(paths).toHaveLength(2);
    expect(paths[0]!.closed).toBe(true);
    expect(paths[1]).toEqual({ closed: false, points: [{ x: 0, y: 0 }, { x: -5, y: -5 }, { x: 0, y: -5 }] });
  });

  it('turns arcs into curves on the same circle, flags written together or not', () => {
    for (const d of ['M10 0A10 10 0 0 1 0 10', 'M10 0a10 10 0 01-10 10']) {
      const [p] = parsePath(d);
      expect(p!.points).toHaveLength(2);
      expect(p!.points[0]!.out).toEqual({ x: near(10), y: near(5.52) });
      expect(p!.points[1]).toMatchObject({ x: 0, y: 10, in: { x: near(5.52), y: near(10) } });
    }
    expect(pathBounds(parsePath('M0 0A5 5 0 1 0 10 0'))).toEqual({ x: near(0), y: near(0), width: near(10), height: near(5) });
  });

  it('drops the point a closed path repeats at its end, and keeps its curve', () => {
    const [p] = parsePath('M0 0C0 5 5 10 10 10C10 5 5 0 0 0Z');
    expect(p!.points).toHaveLength(2);
    expect(p!.points[0]).toMatchObject({ x: 0, y: 0, in: { x: 5, y: 0 }, out: { x: 0, y: 5 } });
  });

  it('stops where the data stops making sense', () => {
    expect(formatPath(parsePath('M0 0L10 10L20'))).toBe('M0 0L10 10');
    expect(parsePath('nothing here')).toEqual([]);
  });

  it('knows how far curves reach', () => {
    expect(pathBounds(parsePath('M0 0C0 20 30 20 30 0'))).toEqual({ x: 0, y: 0, width: 30, height: near(15) });
    expect(pathBounds([])).toBeNull();
  });

  it('rounds boxes as CSS does', () => {
    const r = (n: number) => ({ x: n, y: n });
    expect(boxPath(0, 0, 40, 20).points).toHaveLength(4);
    expect(boxPath(0, 0, 40, 20, [r(5), r(0), r(5), r(0)]).points).toHaveLength(6);
    // A pill: radii too big for the box shrink until they fit.
    const pill = boxPath(0, 0, 40, 20, [r(99), r(99), r(99), r(99)]);
    expect(pill.points).toHaveLength(6);
    expect(area([pill])).toBeCloseTo(20 * 20 + Math.PI * 100, 0);
    // A circle meets itself all around.
    expect(boxPath(0, 0, 20, 20, [r(10), r(10), r(10), r(10)]).points).toHaveLength(4);
  });

  it('adds a point without moving the line', () => {
    const [curve] = parsePath('M0 0C0 20 30 20 30 0');
    const split = splitSegment(curve!, 0, 0.3);
    expect(split.points).toHaveLength(3);
    expect(isSmooth(split.points[1]!)).toBe(true);
    expect(pathBounds([split])).toEqual({ x: 0, y: 0, width: near(30), height: near(15) });
    const straight = splitSegment(boxPath(0, 0, 10, 10), 3, 0.5);
    expect(straight.points[4]).toEqual({ x: 0, y: 5 });
  });

  it('finds the nearest place on a path', () => {
    expect(nearestOn(boxPath(0, 0, 10, 10), { x: 4, y: -3 })).toMatchObject({ segment: 0, t: near(0.4), distance: near(3) });
    const [curve] = parsePath('M0 0C0 20 30 20 30 0');
    expect(nearestOn(curve!, { x: 15, y: 30 })).toMatchObject({ t: near(0.5), at: { x: near(15), y: near(15) } });
  });

  it('smooths a corner along its neighbours', () => {
    const [p] = parsePath('M0 0L10 10L20 0');
    const smooth = smoothPoint(p!, 1);
    expect(smooth.in!.y).toBe(10);
    expect(smooth.out!.x).toBeGreaterThan(10);
    expect(isSmooth(smooth)).toBe(true);
    expect(smoothPoint(p!, 0).in).toBeUndefined();
  });
});

describe('transforms', () => {
  it('reads SVG and CSS lists in order', () => {
    const m = parseTransform('translate(10 20) scale(2)')!;
    expect(apply(m, { x: 3, y: 4 })).toEqual({ x: 16, y: 28 });
    expect(apply(parseTransform('rotate(90 10 10)')!, { x: 20, y: 10 })).toEqual({ x: near(10), y: near(20) });
    expect(apply(parseTransform('translate(50%, -50%) scaleX(-1)', { width: 20, height: 10 })!, { x: 1, y: 0 })).toEqual({ x: 9, y: -5 });
    expect(apply(parseTransform('rotate(0.25turn)')!, { x: 1, y: 0 })).toEqual({ x: near(0), y: near(1) });
    expect(parseTransform('rotateX(20deg)')).toBeNull();
    const back = multiply(invert(m)!, m);
    expect(back.map((n) => Math.round(n * 1e6) / 1e6 || 0)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(invert([1, 2, 2, 4, 0, 0])).toBeNull();
  });
});

describe('drawings', () => {
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="red"><g transform="translate(2 2)"><rect width="10" height="10" fill="blue"/><path d="M0 0L5 5"/></g><text>hi</text></svg>';

  it('reads shapes where they end up, with the paint they inherit', () => {
    const v = readVector(icon);
    expect(v.others).toBe(true);
    expect(v.shapes.map((s) => s.index)).toEqual([0, 1]);
    expect(v.shapes[0]!.paths[0]!.points[0]).toEqual({ x: 2, y: 2 });
    expect(v.shapes[0]!.paint).toMatchObject({ fill: 'blue', stroke: 'red' });
    expect(v.view).toMatchObject({ width: 24, height: 24, stretch: false });
  });

  it('writes edits back in the shape’s own coordinates, and leaves the rest alone', () => {
    const v = readVector(icon);
    const [box] = v.shapes[0]!.paths;
    const moved = { ...box!, points: box!.points.map((p, i) => (i === 0 ? { x: 0, y: 0 } : p)) };
    const next = writeVector(icon, [{ index: 0, paths: [moved] }, { index: 1, paths: [] }], { x: -1, y: 0, width: 25, height: 24 });
    expect(next).toContain('<path d="M-2 -2L10 0L10 10L0 10Z" fill="blue"/>');
    expect(next).not.toContain('M0 0L5 5');
    expect(next).toContain('viewBox="-1 0 25 24"');
    expect(next).toContain('<text>hi</text>');
  });

  it('fits a drawing into its layer as the browser does', () => {
    const { view } = readVector(icon);
    expect(apply(viewMatrix(view, 48, 24), { x: 0, y: 0 })).toEqual({ x: 12, y: 0 });
    expect(apply(viewMatrix({ ...view!, stretch: true }, 48, 24), { x: 24, y: 24 })).toEqual({ x: 48, y: 24 });
  });
});

describe('combining areas', () => {
  const a = region(boxPath(0, 0, 100, 100));
  const b = region(boxPath(50, 50, 100, 100));

  it('adds, takes away, keeps the overlap or leaves it out', () => {
    expect(area(combineRegions([a, b], 'union'))).toBeCloseTo(17500);
    expect(area(combineRegions([a, b], 'subtract'))).toBeCloseTo(7500);
    expect(area(combineRegions([a, b], 'intersect'))).toBeCloseTo(2500);
    expect(area(combineRegions([a, b], 'exclude'))).toBeCloseTo(15000);
    expect(combineRegions([a, b], 'union')[0]!.points).toHaveLength(8);
  });

  it('keeps curves as curves', () => {
    const circle = region(ellipsePath(100, 50, 50, 50));
    const joined = combineRegions([a, circle], 'union');
    expect(joined).toHaveLength(1);
    expect(area(joined)).toBeCloseTo(10000 + (Math.PI * 2500) / 2, -1);
    expect(joined[0]!.points.length).toBeLessThan(9);
    expect(area(combineRegions([a, circle], 'subtract'))).toBeCloseTo(10000 - (Math.PI * 2500) / 2, -1);
  });

  it('cuts holes', () => {
    const hole = combineRegions([a, region(ellipsePath(50, 50, 20, 20))], 'subtract');
    expect(hole).toHaveLength(2);
    expect(area(hole)).toBeCloseTo(10000 - Math.PI * 400, 0);
  });

  it('subtracts everything above the bottom shape, and intersects all of them', () => {
    const c = region(boxPath(0, 90, 20, 100));
    expect(area(combineRegions([a, b, c], 'subtract'))).toBeCloseTo(7300);
    const d = region(boxPath(60, 60, 10, 200));
    expect(area(combineRegions([a, b, d], 'intersect'))).toBeCloseTo(400);
    expect(combineRegions([a, b, c], 'intersect')).toEqual([]);
  });

  it('handles shapes that only touch, are the same, or lie apart', () => {
    const beside = region(boxPath(100, 0, 50, 100));
    expect(area(combineRegions([a, beside], 'union'))).toBeCloseTo(15000);
    expect(combineRegions([a, beside], 'union')).toHaveLength(1);
    expect(combineRegions([a, beside], 'union')[0]!.points).toHaveLength(4);
    expect(combineRegions([a, beside], 'intersect')).toEqual([]);
    expect(combineRegions([a, a], 'subtract')).toEqual([]);
    expect(area(combineRegions([a, a], 'union'))).toBeCloseTo(10000);
    const same = region(ellipsePath(50, 50, 50, 50));
    expect(area(combineRegions([same, same], 'union'))).toBeCloseTo(Math.PI * 2500, -1);
    expect(combineRegions([a, region(boxPath(200, 0, 10, 10))], 'union')).toHaveLength(2);
  });

  it('counts overlapping parts of one shape by its fill rule', () => {
    const paths = parsePath('M0 0H30V30H0ZM10 10H20V20H10Z');
    const all = region(boxPath(0, 0, 30, 30));
    expect(area(combineRegions([{ paths, rule: 'nonzero' }, all], 'intersect'))).toBeCloseTo(900);
    expect(area(combineRegions([{ paths, rule: 'evenodd' }, all], 'intersect'))).toBeCloseTo(800);
  });
});
