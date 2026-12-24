import { FillRule, pathFromPathData, PathBoolean, PathBooleanOperation, pathToPathData, type Path } from 'path-bool';
import type { CombineOperation } from './operations.ts';
import { formatPath, parsePath, pathBounds, segmentAt, segmentCount, type PathPoint, type SubPath } from './path.ts';

/** The area a shape covers: its outline, and how overlapping parts of it count. */
export interface Region {
  paths: SubPath[];
  rule: 'nonzero' | 'evenodd';
}

const OPERATIONS: Record<CombineOperation, PathBooleanOperation> = {
  union: PathBooleanOperation.Union,
  subtract: PathBooleanOperation.Difference,
  intersect: PathBooleanOperation.Intersection,
  exclude: PathBooleanOperation.Exclusion,
};

/** A fill closes every line, so the area does too. */
const closed = (paths: readonly SubPath[]): SubPath[] => paths.filter((p) => p.points.length > 2 || p.points.some((q) => q.in || q.out)).map((p) => ({ ...p, closed: true }));

const toPath = (r: Region): { path: Path; fillRule: FillRule } => ({
  path: pathFromPathData(formatPath(closed(r.paths))),
  fillRule: r.rule === 'evenodd' ? FillRule.EvenOdd : FillRule.NonZero,
});

const fromPaths = (paths: Path[]): SubPath[] => parsePath(paths.map((p) => pathToPathData(p)).join(' ')).map((p) => straighten({ ...p, closed: true }));

/** Points in the middle of a straight side, left where shapes met, are dropped. */
function straighten(path: SubPath): SubPath {
  let { points } = path;
  for (let i = 0; i < points.length && points.length > 3; ) {
    const n = points.length;
    const before = segmentAt({ closed: true, points }, (i + n - 1) % n);
    const after = segmentAt({ closed: true, points }, i);
    const p = points[i]!;
    const a = { x: p.x - before.from.x, y: p.y - before.from.y };
    const b = { x: after.to.x - p.x, y: after.to.y - p.y };
    const long = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
    const inLine = !before.curved && !after.curved && Math.abs(a.x * b.y - a.y * b.x) <= 1e-3 * Math.max(long, 1e-6) && a.x * b.x + a.y * b.y >= 0;
    if (inLine) points = points.filter((_, k) => k !== i);
    else i++;
  }
  return { closed: true, points };
}

/** A sliver from shapes that only touch isn't an area. */
function hasArea(path: SubPath): boolean {
  const flat = flatten(path);
  let twice = 0;
  flat.forEach((p, i) => {
    const q = flat[(i + 1) % flat.length]!;
    twice += p.x * q.y - q.x * p.y;
  });
  return Math.abs(twice) / 2 > 1e-3;
}

function flatten(path: SubPath): PathPoint[] {
  const out: PathPoint[] = [];
  for (let i = 0; i < segmentCount(path); i++) {
    const s = segmentAt(path, i);
    out.push(s.from);
    if (s.curved) out.push(s.c1, s.c2);
  }
  return out;
}

/**
 * One area out of several, in stacking order from the bottom: all of them (union), the bottom one without the
 * others (subtract), where all of them overlap (intersect) or where an odd number do (exclude). The result's
 * holes show with the even-odd rule. Empty when nothing is left.
 */
export function combineRegions(regions: readonly Region[], operation: CombineOperation): SubPath[] {
  const inputs = regions.map(toPath);
  if (operation === 'intersect') {
    // Two at a time: the overlap of all of them, whatever the library makes of more.
    const result = inputs.reduce((acc, next) => {
      const paths = new PathBoolean([acc, next]).get(PathBooleanOperation.Intersection);
      return { path: paths.flat(), fillRule: FillRule.EvenOdd };
    });
    return result.path.length ? fromPaths([result.path]).filter(hasArea) : [];
  }
  return fromPaths(new PathBoolean(inputs).get(OPERATIONS[operation])).filter(hasArea);
}

/** The area covered by several shapes together (the shapes of one drawing, say). */
export function mergeRegions(regions: readonly Region[]): Region {
  if (regions.length === 1) return regions[0]!;
  return { paths: combineRegions(regions, 'union'), rule: 'evenodd' };
}

export const isEmptyRegion = (r: Region): boolean => !closed(r.paths).length || !pathBounds(r.paths);
