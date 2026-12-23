/** Tidying layers into even rows and columns, and repeating them in a grid. Pure. */
import type { Box } from './canvas-math.ts';

/** The gap most of the list has (the median when none repeats), never negative. */
function usualGap(gaps: number[]): number {
  if (!gaps.length) return 0;
  const count = new Map<number, number>();
  for (const g of gaps.map(Math.round)) count.set(g, (count.get(g) ?? 0) + 1);
  const [value, times] = [...count].sort((a, b) => b[1] - a[1])[0]!;
  const sorted = gaps.map(Math.round).sort((a, b) => a - b);
  return Math.max(0, times > 1 ? value : sorted[Math.floor((sorted.length - 1) / 2)]!);
}

/** Boxes in lines across `cross`: a box joins a line when its middle falls inside the line's first box. */
function linesOf(boxes: Box[], horizontal: boolean): number[][] {
  const start = (b: Box) => (horizontal ? b.y : b.x);
  const size = (b: Box) => (horizontal ? b.height : b.width);
  const along = (b: Box) => (horizontal ? b.x : b.y);
  const order = boxes.map((_, i) => i).sort((p, q) => start(boxes[p]!) - start(boxes[q]!));
  const lines: Array<{ from: number; to: number; items: number[] }> = [];
  for (const i of order) {
    const b = boxes[i]!;
    const mid = start(b) + size(b) / 2;
    const line = lines.find((l) => mid > l.from && mid < l.to);
    if (line) line.items.push(i);
    else lines.push({ from: start(b), to: start(b) + size(b), items: [i] });
  }
  return lines.map((l) => l.items.sort((p, q) => along(boxes[p]!) - along(boxes[q]!)));
}

/**
 * Where each box goes when tidied up. One row or column gets even gaps and keeps its other axis; anything else
 * becomes a grid from its top-left corner, in reading order, with the gaps it mostly had. Whole pixels.
 */
export function tidy(boxes: Box[]): Array<{ x: number; y: number }> {
  const out = boxes.map((b) => ({ x: b.x, y: b.y }));
  if (boxes.length < 2) return out;
  const rows = linesOf(boxes, true);
  const columns = linesOf(boxes, false);
  const spread = (line: number[], axis: 'x' | 'y') => {
    const size = (i: number) => (axis === 'x' ? boxes[i]!.width : boxes[i]!.height);
    const gap = usualGap(line.slice(1).map((i, k) => boxes[i]![axis] - (boxes[line[k]!]![axis] + size(line[k]!))));
    let at = boxes[line[0]!]![axis];
    for (const i of line) {
      out[i]![axis] = Math.round(at);
      at += size(i) + gap;
    }
  };
  if (rows.length === 1) spread(rows[0]!, 'x');
  else if (columns.length === 1) spread(columns[0]!, 'y');
  else {
    const count = Math.max(...rows.map((r) => r.length));
    const order = rows.flat();
    const widths = Array.from({ length: count }, (_, c) => Math.max(...order.filter((_, k) => k % count === c).map((i) => boxes[i]!.width)));
    const gapsX = rows.flatMap((r) => r.slice(1).map((i, k) => boxes[i]!.x - (boxes[r[k]!]!.x + boxes[r[k]!]!.width)));
    const gapX = usualGap(gapsX);
    const bottoms = rows.map((r) => Math.max(...r.map((i) => boxes[i]!.y + boxes[i]!.height)));
    const tops = rows.map((r) => Math.min(...r.map((i) => boxes[i]!.y)));
    const gapY = usualGap(tops.slice(1).map((t, k) => t - bottoms[k]!));
    const left = Math.min(...boxes.map((b) => b.x));
    let y = Math.min(...tops);
    for (let k = 0; k < order.length; k += count) {
      const row = order.slice(k, k + count);
      let x = left;
      row.forEach((i, c) => {
        out[i] = { x: Math.round(x), y: Math.round(y) };
        x += widths[c]! + gapX;
      });
      y += Math.max(...row.map((i) => boxes[i]!.height)) + gapY;
    }
  }
  return out;
}

/** Offsets of the copies in a grid of `columns` × `rows` cells, in reading order (the first cell is the original). */
export function gridOffsets(cell: { width: number; height: number }, grid: { columns: number; rows: number; gapX: number; gapY: number }): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.columns; c++) if (r || c) out.push({ x: Math.round(c * (cell.width + grid.gapX)), y: Math.round(r * (cell.height + grid.gapY)) });
  }
  return out;
}
