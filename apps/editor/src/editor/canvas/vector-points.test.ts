import { describe, expect, it } from 'vitest';
import { formatPath, parsePath, type Matrix } from '@openpaper/core';
import { allPoints, changedShapes, deletePoints, hitTest, insertPoint, keyOf, moveHandle, movePoints, pathsOf, pointAt, pointsIn, pullHandles, setClosed, setSmooth, shownHandles, type EditShape } from './vector-points.ts';

const shape = (d: string, index = 0): EditShape => ({ index, paths: parsePath(d) });
const square = [shape('M0 0L10 0L10 10L0 10Z')];
const curve = [shape('M0 0C0 -10 20 -10 20 0C20 10 40 10 40 0')];
/** Four times as big, from 100,50. */
const zoomed: Matrix = [4, 0, 0, 4, 100, 50];
const d = (shapes: readonly EditShape[]) => shapes.map((s) => formatPath(s.paths)).join(' | ');
const none = new Set<string>();

describe('picking', () => {
  it('finds the point, else the line, within reach on screen', () => {
    expect(hitTest(square, none, { x: 142, y: 51 }, zoomed, 8)).toEqual({ kind: 'point', shape: 0, path: 0, point: 1 });
    const line = hitTest(square, none, { x: 120, y: 53 }, zoomed, 8);
    expect(line).toMatchObject({ kind: 'segment', segment: 0, at: { x: 5, y: 0 } });
    expect(hitTest(square, none, { x: 120, y: 70 }, zoomed, 8)).toBeNull();
  });

  it('leaves some line to press between points close together', () => {
    const small: Matrix = [1.6, 0, 0, 1.6, 0, 0];
    expect(hitTest(square, none, { x: 1, y: 0 }, small, 8)).toMatchObject({ kind: 'point', point: 0 });
    expect(hitTest(square, none, { x: 8, y: 0 }, small, 8)).toMatchObject({ kind: 'segment', segment: 0 });
  });

  it('finds handles only where they show, and the point under one first', () => {
    const at = { x: 100 + 20 * 4, y: 50 - 10 * 4 };
    expect(hitTest(curve, none, at, zoomed, 8)).toBeNull();
    // The handle of the middle point shows with the first one too: the line between them is theirs.
    expect(hitTest(curve, new Set(['0:0:0']), at, zoomed, 8)).toEqual({ kind: 'handle', shape: 0, path: 0, point: 1, side: 'in' });
    expect(shownHandles(curve, new Set(['0:0:1']))).toHaveLength(4);
  });

  it('works on turned drawings and picks an area', () => {
    const turned: Matrix = [0, 1, -1, 0, 50, 0];
    expect(hitTest(square, none, { x: 50, y: 10 }, turned, 4)).toMatchObject({ kind: 'point', point: 1 });
    expect(pointsIn(square, { x: 95, y: 45, width: 50, height: 10 }, zoomed)).toEqual(['0:0:0', '0:0:1']);
  });
});

describe('changing', () => {
  it('moves points with their handles, and only sends the shapes that changed', () => {
    const two = [...square, shape('M0 0L5 5', 3)];
    const moved = movePoints(two, ['3:0:1'], { x: 1, y: 2 });
    expect(d(moved)).toBe('M0 0L10 0L10 10L0 10Z | M0 0L6 7');
    expect(changedShapes(two, moved).map((s) => s.index)).toEqual([3]);
    expect(pointAt(movePoints(curve, ['0:0:1'], { x: 1, y: 1 }), { shape: 0, path: 0, point: 1 })).toEqual({ x: 21, y: 1, in: { x: 21, y: -9 }, out: { x: 21, y: 11 } });
  });

  it('turns both handles of a smooth point, or one alone', () => {
    const ref = { shape: 0, path: 0, point: 1 };
    const both = pointAt(moveHandle(curve, ref, 'out', { x: 40, y: 0 }, false), ref)!;
    expect(both.out).toEqual({ x: 40, y: 0 });
    expect(both.in!.x).toBeCloseTo(10);
    expect(both.in!.y).toBeCloseTo(0);
    expect(pointAt(moveHandle(curve, ref, 'out', { x: 40, y: 0 }, true), ref)!.in).toEqual({ x: 20, y: -10 });
    expect(pointAt(pullHandles(square, { shape: 0, path: 0, point: 0 }, { x: 3, y: 1 }), { shape: 0, path: 0, point: 0 })).toEqual({ x: 0, y: 0, out: { x: 3, y: 1 }, in: { x: -3, y: -1 } });
  });

  it('makes curves of corners and back', () => {
    const round = setSmooth(square, ['0:0:0'], true);
    expect(pointAt(round, { shape: 0, path: 0, point: 0 })).toMatchObject({ in: expect.anything(), out: expect.anything() });
    expect(d(setSmooth(round, ['0:0:0'], false))).toBe(d(square));
  });

  it('adds a point on a line without changing its course', () => {
    const hit = hitTest(square, none, { x: 120, y: 50 }, zoomed, 8);
    if (hit?.kind !== 'segment') throw new Error('no line');
    const { shapes, added } = insertPoint(square, hit);
    expect(keyOf(added)).toBe('0:0:1');
    expect(d(shapes)).toBe('M0 0L5 0L10 0L10 10L0 10Z');
  });

  it('deletes points: a path with one left goes, two left are a line', () => {
    expect(d(deletePoints(square, new Set(['0:0:1'])))).toBe('M0 0L10 10L0 10Z');
    expect(d(deletePoints(square, new Set(['0:0:1', '0:0:2'])))).toBe('M0 0L0 10');
    expect(deletePoints(square, new Set(allPoints(square).map(keyOf)))[0]!.paths).toEqual([]);
  });

  it('closes and opens paths', () => {
    const open = [shape('M0 0L10 0L10 10')];
    expect(d(setClosed(open, pathsOf(['0:0:1']), true))).toBe('M0 0L10 0L10 10Z');
    expect(d(setClosed(square, [{ shape: 0, path: 0 }], false))).toBe('M0 0L10 0L10 10L0 10');
    expect(d(setClosed([shape('M0 0L10 0')], [{ shape: 0, path: 0 }], true))).toBe('M0 0L10 0');
  });
});
