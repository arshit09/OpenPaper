import { useLayoutEffect, useReducer, useRef } from 'react';
import { flushSync } from 'react-dom';
import { camera } from '../../state/store.ts';
import { layoutAnimating, screenRectOf, subscribeLayout, type Rect } from './geometry.ts';

function sameRect(a: Rect | null | undefined, b: Rect | null | undefined): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** Unchanged frames before rect tracking sleeps until something can move layers again. */
const QUIET_FRAMES = 3;

/**
 * Keep something measured on layers current. Layout can change without React knowing (fonts, images,
 * live builds, transitions, typing), so it is measured again every frame — but only while something
 * changes: the loop sleeps after a few unchanged frames and wakes on any canvas change.
 */
export function useMeasured<T>(ids: string[], read: () => T, same: (a: T, b: T) => boolean): T | null {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const value = useRef<T | null>(null);
  const idsKey = ids.join('|');
  useLayoutEffect(() => {
    let first = true;
    const measure = (): boolean => {
      const next = read();
      if (!first && same(next, value.current as T)) return false;
      first = false;
      value.current = next;
      return true;
    };
    let frame = 0;
    let quiet = 0;
    const tick = () => {
      frame = 0;
      if (measure()) {
        quiet = 0;
        // Render before this frame paints, so outlines move with the content.
        flushSync(force);
      } else if (++quiet >= QUIET_FRAMES && !layoutAnimating(ids)) return;
      frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      quiet = 0;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    if (measure()) force();
    wake();
    const unsubscribe = subscribeLayout(wake);
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [idsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return value.current;
}

const NO_RECTS: Record<string, Rect | null> = {};

/** On-screen rects of layers. The camera counts too: page-anchored pins and gesture visuals are placed from it. */
export function useScreenRects(ids: string[]): Record<string, Rect | null> {
  const measured = useMeasured(
    ids,
    () => ({ cam: { ...camera() }, rects: Object.fromEntries(ids.map((id) => [id, screenRectOf(id)])) as Record<string, Rect | null> }),
    (a, b) => a.cam.x === b.cam.x && a.cam.y === b.cam.y && a.cam.zoom === b.cam.zoom && ids.every((id) => sameRect(a.rects[id], b.rects[id]))
  );
  return measured?.rects ?? NO_RECTS;
}
