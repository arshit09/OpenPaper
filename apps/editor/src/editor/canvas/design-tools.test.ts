import { describe, expect, it } from 'vitest';
import { gridOffsets, tidy } from './arrange.ts';
import { guideBands, guideLines } from './layout-guides.ts';
import { lineDrawing, penDrawing, penPath, polygonPoints, snapDirection } from './shapes.ts';
import { edgeView, fitsIn, snapEdges, snapMove, snapPoint, snapView } from './snapping.ts';
import { formatRadii, normalizeAngle, parseRadii, placeInGroup, resizeGroupBox, resizeOffset, resizeSize, rotate, rotationOf, turnBetween } from './transform.ts';

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const targets = (boxes: ReturnType<typeof box>[], x: number[] = [], y: number[] = []) => ({ boxes, x, y });

describe('snapping', () => {
  it('lines up the nearest edge or middle within reach', () => {
    const other = box(100, 300, 200, 100);
    expect(snapMove(box(104, 0, 50, 50), targets([other]), 6)).toEqual({ dx: -4, dy: 0 });
    // Middle to middle: 200 is the target's middle.
    expect(snapMove(box(177, 0, 50, 50), targets([other]), 6).dx).toBe(-2);
    expect(snapMove(box(120, 0, 50, 50), targets([other]), 6).dx).toBe(0);
  });

  it('snaps to guides, and leaves a locked axis alone', () => {
    const t = targets([], [40], [90]);
    expect(snapMove(box(43, 88, 10, 10), t, 6)).toEqual({ dx: -3, dy: 2 });
    expect(snapMove(box(43, 88, 10, 10), t, 6, { x: true, y: false })).toEqual({ dx: -3, dy: 0 });
  });

  it('centres between two layers and continues a rhythm', () => {
    const a = box(0, 0, 100, 40);
    const b = box(300, 0, 100, 40);
    // 100 → 300 leaves 200: a 60px layer sits at 170.
    expect(snapMove(box(173, 7, 60, 30), targets([a, b]), 4).dx).toBe(-3);
    const row = [box(0, 0, 50, 40), box(70, 0, 50, 40)];
    expect(snapMove(box(143, 5, 77, 30), targets(row), 4).dx).toBe(-3);
    const view = snapView(box(140, 5, 77, 30), targets(row));
    expect(view.gaps.map((g) => g.value)).toEqual([20, 20]);
  });

  it('lines up with the frame around, without counting it as a neighbour', () => {
    const frame = box(0, 0, 400, 300);
    const t = { ...targets([box(0, 100, 50, 40), box(70, 100, 50, 40)]), frame };
    expect(snapMove(box(343, 0, 60, 30), t, 6).dx).toBe(-3);
    expect(snapMove(box(143, 105, 30, 30), t, 4).dx).toBe(-3);
    expect(snapPoint({ x: 203, y: 148 }, t, 6)).toEqual({ x: 200, y: 150 });
  });

  it('draws one line per aligned edge, over both layers', () => {
    const view = snapView(box(100, 0, 50, 50), targets([box(100, 300, 200, 100)]));
    expect(view.lines).toEqual([{ x1: 100, y1: 0, x2: 100, y2: 400 }]);
  });

  it('snaps only the edge a resize drags', () => {
    const t = targets([box(200, 0, 100, 100)]);
    expect(snapEdges(box(0, 0, 196, 50), 1, 0, t, 6)).toEqual(box(0, 0, 200, 50));
    expect(snapEdges(box(204, 0, 50, 50), -1, 0, t, 6)).toEqual(box(200, 0, 54, 50));
    expect(edgeView(box(0, 0, 200, 50), 1, 0, t).lines).toHaveLength(1);
  });

  it('drops a layer only into frames it fits in', () => {
    expect(fitsIn(box(0, 0, 100, 40), box(0, 0, 100, 100))).toBe(true);
    // One card passing over another of its size only trades places with it.
    expect(fitsIn(box(0, 0, 100, 100), box(0, 0, 100, 100))).toBe(false);
    expect(fitsIn(box(0, 0, 101, 100), box(0, 0, 100, 100))).toBe(false);
  });
});

describe('layout guides', () => {
  it('shares the width between the columns', () => {
    const bands = guideBands([{ type: 'columns', count: 4, gutter: 20, margin: 30 }], { width: 400, height: 200 });
    expect(bands).toHaveLength(4);
    expect(bands[0]).toEqual({ axis: 'x', start: 30, size: 70 });
    expect(bands[3]!.start + bands[3]!.size).toBe(370);
  });
  it('gives the lines to snap to, in canvas px', () => {
    const lines = guideLines([{ type: 'rows', count: 2, gutter: 10, margin: 0 }, { type: 'grid', size: 100 }], box(1000, 500, 200, 110));
    expect(lines.y).toEqual([500, 550, 560, 610, 600]);
    expect(lines.x).toEqual([1000, 1100, 1200]);
  });
  it('has nothing to draw when the gutters leave no room', () => {
    expect(guideBands([{ type: 'columns', count: 10, gutter: 50, margin: 0 }], { width: 100, height: 100 })).toEqual([]);
  });
});

describe('transform', () => {
  it('reads the rotation of a layer', () => {
    expect(rotationOf({ rotate: '30deg' })).toBe(30);
    expect(rotationOf({ rotate: '0.5turn' })).toBe(180);
    expect(rotationOf({ rotate: '10deg', transform: 'scaleX(-1) rotate(-45deg)' })).toBe(-35);
    expect(rotationOf({})).toBe(0);
    expect(normalizeAngle(-190)).toBe(170);
  });

  it('keeps the opposite corner still when a rotated layer is resized', () => {
    const from = { width: 100, height: 60 };
    const to = { width: 140, height: 90 };
    const angle = 30;
    const o = resizeOffset(from, to, 1, 1, angle, false);
    const corner = (size: typeof from, left: number, top: number) => {
      const c = { x: left + size.width / 2, y: top + size.height / 2 };
      const r = rotate({ x: -size.width / 2, y: -size.height / 2 }, angle);
      return { x: c.x + r.x, y: c.y + r.y };
    };
    const before = corner(from, 0, 0);
    const after = corner(to, o.x, o.y);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('resizes with proportions and from the middle, never below 1px', () => {
    expect(resizeSize({ width: 100, height: 50 }, 1, 1, { x: 100, y: 0 }, { keepRatio: true })).toEqual({ width: 200, height: 100 });
    expect(resizeSize({ width: 100, height: 50 }, 1, 0, { x: 10, y: 99 }, { fromCenter: true })).toEqual({ width: 120, height: 50 });
    expect(resizeSize({ width: 100, height: 50 }, 1, 1, { x: -500, y: -500 }, {})).toEqual({ width: 1, height: 1 });
  });

  it('resizes a group from its corner, its layers in proportion', () => {
    const from = box(0, 0, 200, 100);
    const to = resizeGroupBox(from, -1, -1, { x: 100, y: 50 }, {});
    expect(to).toEqual(box(100, 50, 100, 50));
    expect(placeInGroup(box(150, 0, 50, 100), from, to)).toEqual(box(175, 50, 25, 50));
  });

  it('turns in whole degrees, in 15° steps with Shift', () => {
    const c = { x: 0, y: 0 };
    expect(turnBetween(c, { x: 10, y: 0 }, { x: 0, y: 10 }, 0, null)).toBe(90);
    expect(turnBetween(c, { x: 10, y: 0 }, { x: 10, y: 3 }, 5, 15)).toBe(10); // 5 + 16.7 → 15
  });

  it('reads and writes corner radii', () => {
    expect(parseRadii({ borderRadius: '8px' })).toEqual([8, 8, 8, 8]);
    expect(parseRadii({ borderRadius: '8px 4px 0' })).toEqual([8, 4, 0, 4]);
    expect(parseRadii({ borderRadius: '8px', borderTopRightRadius: '2px' })).toEqual([8, 2, 8, 8]);
    expect(parseRadii({ borderRadius: '50%' })).toBeNull();
    expect(parseRadii({ borderRadius: 'var(--radius)' })).toBeNull();
    expect(parseRadii({})).toEqual([0, 0, 0, 0]);
    expect(formatRadii([8, 8, 8.2, 8])).toBe('8px');
    expect(formatRadii([8, 0, 0, 8])).toBe('8px 0px 0px 8px');
  });
});

describe('tidy', () => {
  it('evens the gaps of a row and leaves its other axis', () => {
    expect(tidy([box(0, 0, 50, 50), box(60, 4, 50, 50), box(120, 0, 50, 50), box(200, 0, 50, 50)])).toEqual([
      { x: 0, y: 0 },
      { x: 60, y: 4 },
      { x: 120, y: 0 },
      { x: 180, y: 0 },
    ]);
  });
  it('evens the gaps of a column', () => {
    expect(tidy([box(0, 200, 50, 50), box(0, 0, 50, 50), box(0, 60, 50, 50)]).map((p) => p.y)).toEqual([120, 0, 60]);
  });
  it('makes a grid from loose layers, in reading order', () => {
    const loose = [box(0, 0, 100, 50), box(113, 6, 80, 50), box(3, 72, 100, 50), box(121, 70, 100, 50)];
    expect(tidy(loose)).toEqual([
      { x: 0, y: 0 },
      { x: 113, y: 0 },
      { x: 0, y: 64 },
      { x: 113, y: 64 },
    ]);
  });
  it('lays out the copies of a repeated grid', () => {
    expect(gridOffsets({ width: 100, height: 40 }, { columns: 2, rows: 2, gapX: 10, gapY: 20 })).toEqual([
      { x: 110, y: 0 },
      { x: 0, y: 60 },
      { x: 110, y: 60 },
    ]);
  });
});

describe('shapes', () => {
  it('boxes a line with room for its width', () => {
    const d = lineDrawing({ x: 10, y: 10 }, { x: 110, y: 10 });
    expect(d.box).toEqual(box(9, 9, 102, 2));
    expect(d.svg).toContain('d="M1 1L101 1"');
  });
  it('puts the arrow head at the end of the drag', () => {
    const d = lineDrawing({ x: 100, y: 0 }, { x: 0, y: 0 }, { arrow: true });
    expect(d.svg).toMatch(/M\S+ \S+L1 6M9\.66 11L1 6L9\.66 1/);
  });
  it('fills the box with a triangle and a star', () => {
    const t = polygonPoints(90, 60, 3);
    expect(t[0]).toEqual({ x: 45, y: 0 });
    expect(Math.max(...t.map((p) => p.y))).toBeCloseTo(60);
    expect(Math.min(...t.map((p) => p.x))).toBeCloseTo(0);
    expect(polygonPoints(100, 100, 5, 0.38)).toHaveLength(10);
  });
  it('writes straight and curved pen segments', () => {
    expect(penPath([{ x: 0, y: 0 }, { x: 10, y: 0 }], false)).toBe('M0 0L10 0');
    expect(penPath([{ x: 0, y: 0, handle: { x: 5, y: 5 } }, { x: 10, y: 0 }], true)).toBe('M0 0C5 5 10 0 10 0C10 0 -5 -5 0 0Z');
  });
  it('boxes the whole curve, not just its points', () => {
    const d = penDrawing([{ x: 0, y: 0, handle: { x: 0, y: -40 } }, { x: 100, y: 0, handle: { x: 0, y: 40 } }], false)!;
    expect(d.box.y).toBeLessThanOrEqual(-30);
    expect(d.box.y).toBeGreaterThanOrEqual(-32);
    expect(penDrawing([{ x: 0, y: 0 }], false)).toBeNull();
  });
  it('snaps a line to 45°', () => {
    const p = snapDirection({ x: 0, y: 0 }, { x: 100, y: 8 });
    expect(p.y).toBeCloseTo(0);
    const q = snapDirection({ x: 0, y: 0 }, { x: 50, y: 45 });
    expect(q.x).toBeCloseTo(q.y);
  });
});
