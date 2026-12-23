/** Operations on how layers sit together: tidying, repeating, masking, turning, and taking fills and borders off. */
import type { NodeRecord, StyleInput } from '@openpaper/core';
import { getState, setState } from '../state/store.ts';
import { command } from '../sync/session.ts';
import { byParent, isPositioned, notify, px, selectedNodes, shiftStyles, updateStyles } from './actions.ts';
import { gridOffsets, tidy } from './canvas/arrange.ts';
import { layoutBox, unionRects, worldRectOf, type Rect } from './canvas/geometry.ts';
import { normalizeAngle, rotationOf, turnAround } from './canvas/transform.ts';

/** Even gaps for a row or column, a grid for anything else. A single frame has its children tidied. */
export function tidyUp() {
  let nodes = selectedNodes();
  if (nodes.length === 1) nodes = nodes[0]!.children.map((id) => getState().doc!.nodes[id]!).filter(Boolean);
  const updates: Array<{ nodeIds: string[]; styles: StyleInput }> = [];
  let candidates = 0;
  for (const group of byParent(nodes.filter((n) => !n.isLocked && n.isVisible && isPositioned(n))).values()) {
    const items = group.map((n) => ({ n, box: worldRectOf(n.id) })).filter((i): i is { n: NodeRecord; box: Rect } => !!i.box);
    if (items.length < 2) continue;
    candidates++;
    tidy(items.map((i) => i.box)).forEach((to, k) => {
      const { n, box } = items[k]!;
      const dx = to.x - box.x;
      const dy = to.y - box.y;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) updates.push({ nodeIds: [n.id], styles: shiftStyles(n, dx, dy) });
    });
  }
  if (!candidates) notify('tidy', 'Select two or more freely placed layers to tidy up');
  else if (updates.length) updateStyles(updates);
  else notify('tidy', 'Already tidy');
}

export interface RepeatGrid {
  columns: number;
  rows: number;
  gapX: number;
  gapY: number;
}

/** What a repeated grid is made of: the box of the selection. */
export function repeatCell(): Rect | null {
  return unionRects(selectedNodes().map((n) => worldRectOf(n.id)).filter((r): r is Rect => !!r));
}

/** Copies of the selection in rows and columns. In a flex layout the copies simply follow the layer. */
export async function repeatGrid(grid: RepeatGrid) {
  const nodes = selectedNodes();
  const cell = repeatCell();
  if (!nodes.length || !cell) return;
  const copies = gridOffsets(cell, grid).map((by) =>
    Object.fromEntries(
      nodes.map((n) => {
        const box = layoutBox(n.id);
        return [n.id, box && isPositioned(n) ? { styles: { left: px(box.x + by.x), top: px(box.y + by.y), right: null, bottom: null } as StyleInput } : {}];
      })
    )
  );
  if (!copies.length) return;
  const ids = nodes.map((n) => n.id);
  const r = await command<{ ids: string[] }>({ type: 'repeat', nodeIds: ids, copies });
  setState({ selection: [...ids, ...(r.ids ?? [])] });
}

/** The bottom layer of the selection clips the others to its shape. */
export async function mask() {
  const { selection } = getState();
  if (selection.length < 2) return notify('mask', 'Select a shape and the layers above it to mask them');
  const r = await command<{ ids: string[] }>({ type: 'mask', nodeIds: selection });
  if (r.ids?.length) setState({ selection: r.ids });
}

/** Turn the selection around its middle. */
export function rotateBy(degrees: number) {
  const items = selectedNodes()
    .filter((n) => !n.isLocked)
    .map((n) => ({ n, world: worldRectOf(n.id) }))
    .filter((i): i is { n: NodeRecord; world: Rect } => !!i.world);
  const all = unionRects(items.map((i) => i.world));
  if (!all) return;
  const center = { x: all.x + all.width / 2, y: all.y + all.height / 2 };
  updateStyles(
    items.map(({ n, world }) => {
      const angle = Math.round(normalizeAngle(rotationOf({ rotate: n.styles.rotate }) + degrees) * 100) / 100;
      const from = { x: world.x + world.width / 2, y: world.y + world.height / 2 };
      const to = items.length > 1 && isPositioned(n) ? turnAround(from, center, degrees) : from;
      return { nodeIds: [n.id], styles: { ...shiftStyles(n, to.x - from.x, to.y - from.y), rotate: angle ? `${angle}deg` : null } };
    })
  );
}

const FILL = /^background/;
const BORDER = /^(border(?!.*Radius)|outline)/;

/** Take the fill or the border off. In vector layers that is the drawing's own. */
export function removePaint(what: 'fill' | 'border') {
  const nodes = selectedNodes().filter((n) => !n.isLocked);
  const vectors = nodes.filter((n) => n.component === 'SVG');
  if (vectors.length) void command({ type: 'setSvgPaint', nodeIds: vectors.map((n) => n.id), paint: what === 'fill' ? { fill: null } : { stroke: null } });
  updateStyles(
    nodes.flatMap((n) => {
      const props = Object.keys(n.styles).filter((k) => (what === 'fill' ? FILL : BORDER).test(k));
      return props.length ? [{ nodeIds: [n.id], styles: Object.fromEntries(props.map((k) => [k, null])) }] : [];
    })
  );
}
