/** Where the last copies were made from, so duplicating again carries on the pattern. */
import type { Point } from './canvas/geometry.ts';

let last: { from: string[]; copies: string[] } | null = null;

export function rememberCopies(from: string[], copies: string[]) {
  last = from.length === copies.length ? { from, copies } : null;
}

/**
 * How far the selected copies are from what they were copied from: duplicating them once more goes the same
 * way again. Null when the selection isn't the last copies.
 */
export function copyStep(selection: readonly string[], placeOf: (id: string) => Point | null): Point | null {
  if (!last || last.copies.length !== selection.length || last.copies.some((id, i) => id !== selection[i])) return null;
  const from = placeOf(last.from[0]!);
  const to = placeOf(last.copies[0]!);
  return from && to ? { x: Math.round(to.x - from.x), y: Math.round(to.y - from.y) } : null;
}
