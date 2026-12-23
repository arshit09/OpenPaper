/** Columns, rows and grids set on a frame: where they are drawn and what layers snap to. Pure. */
import type { LayoutGuide } from '@openpaper/core';
import type { Box } from './canvas-math.ts';

export interface Band {
  axis: 'x' | 'y';
  start: number;
  size: number;
}

/** The columns and rows of a frame of this size, in its own px. */
export function guideBands(guides: readonly LayoutGuide[], frame: { width: number; height: number }): Band[] {
  return guides.flatMap((g) => {
    if (g.type === 'grid') return [];
    const axis = g.type === 'columns' ? 'x' : 'y';
    const size = ((axis === 'x' ? frame.width : frame.height) - g.margin * 2 - g.gutter * (g.count - 1)) / g.count;
    if (size <= 0) return [];
    return Array.from({ length: g.count }, (_, i): Band => ({ axis, start: g.margin + i * (size + g.gutter), size }));
  });
}

/** Every line of a frame's guides, on the canvas. */
export function guideLines(guides: readonly LayoutGuide[], frame: Box): { x: number[]; y: number[] } {
  const x = new Set<number>();
  const y = new Set<number>();
  for (const b of guideBands(guides, frame)) {
    const from = b.axis === 'x' ? frame.x : frame.y;
    const lines = b.axis === 'x' ? x : y;
    lines.add(from + b.start).add(from + b.start + b.size);
  }
  for (const g of guides) {
    if (g.type !== 'grid') continue;
    for (let at = 0; at <= frame.width; at += g.size) x.add(frame.x + at);
    for (let at = 0; at <= frame.height; at += g.size) y.add(frame.y + at);
  }
  return { x: [...x], y: [...y] };
}
