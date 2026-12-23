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
 * Track on-screen rects of nodes. Layout can change without React knowing (fonts, images, live
 * builds, transitions, typing), so rects are re-measured every frame — but only while something
 * changes: the loop sleeps after a few unchanged frames and wakes on any canvas change.
 */
export function useScreenRects(ids: string[]): Record<string, Rect | null> {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const rects = useRef<Record<string, Rect | null>>({});
  const idsKey = ids.join('|');
  useLayoutEffect(() => {
    // The camera counts too: page-anchored pins and gesture visuals are placed from it.
    let cam = { ...camera() };
    const measure = (): boolean => {
      const now = camera();
      let changed = Object.keys(rects.current).length !== ids.length || now.x !== cam.x || now.y !== cam.y || now.zoom !== cam.zoom;
      cam = { ...now };
      const next: Record<string, Rect | null> = {};
      for (const id of ids) {
        const r = screenRectOf(id);
        next[id] = r;
        if (!sameRect(r, rects.current[id])) changed = true;
      }
      if (changed) rects.current = next;
      return changed;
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
  return rects.current;
}
