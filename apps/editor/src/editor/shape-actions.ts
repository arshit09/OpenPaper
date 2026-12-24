/** Making one shape out of several, and shapes into points that can be edited. */
import type { CombineOperation, NodeRecord } from '@openpaper/core';
import { getState, setState } from '../state/store.ts';
import { command } from '../sync/session.ts';
import { notify, selectedNodes } from './actions.ts';
import { layoutBox, type Rect } from './canvas/geometry.ts';
import { startVector } from './canvas/vector-edit.ts';

/** Where these layers and everything in them are laid out: their styles don't always say. */
function boxesOf(nodes: readonly NodeRecord[]): Record<string, Rect> {
  const doc = getState().doc;
  const out: Record<string, Rect> = {};
  const add = (id: string) => {
    const box = layoutBox(id);
    if (box) out[id] = box;
    doc?.nodes[id]?.children.forEach(add);
  };
  nodes.forEach((n) => add(n.id));
  return out;
}

const run = (nodes: readonly NodeRecord[], operation: CombineOperation | 'flatten') =>
  command<{ ids: string[] }>({ type: 'combine', nodeIds: nodes.map((n) => n.id), operation, boxes: boxesOf(nodes) }).then(
    (r) => r.ids ?? [],
    // What can't be combined is said on screen.
    () => []
  );

/** One vector shape out of the selected ones. A group counts as its shapes. */
export async function combine(operation: CombineOperation) {
  const nodes = selectedNodes().filter((n) => !n.isLocked);
  const inside = (n: NodeRecord) => n.component === 'Frame' && n.children.length > 1;
  if (nodes.length < 2 && !(nodes.length === 1 && inside(nodes[0]!))) return notify('combine', 'Select two or more shapes that overlap');
  const ids = await run(nodes, operation);
  if (ids.length) setState({ selection: ids });
}

/** The selected shapes as one vector layer, each with its own paint. */
export async function flatten() {
  const nodes = selectedNodes().filter((n) => !n.isLocked);
  if (!nodes.length) return;
  if (nodes.length === 1 && nodes[0]!.component === 'SVG') return notify('combine', 'Already a vector');
  const ids = await run(nodes, 'flatten');
  if (ids.length) setState({ selection: ids });
}

/** Boxes become vectors first; nothing else has points. */
export const hasPoints = (n: NodeRecord) => n.component === 'SVG' || n.component === 'Rectangle' || (n.component === 'Frame' && !n.children.length);

/** Show the points of the selected shape, to drag, add and delete them. */
export async function editPoints() {
  const nodes = selectedNodes();
  const node = nodes.length === 1 ? nodes[0]! : null;
  if (!node || !hasPoints(node)) return notify('points', 'Select one shape or vector to edit its points');
  if (node.isLocked) return notify('points', 'Unlock the layer to edit its points');
  const id = node.component === 'SVG' ? node.id : (await run([node], 'flatten'))[0];
  if (!id || startVector(id)) return;
  notify('points', node.isVisible ? 'This drawing has no points to edit' : 'Show the layer to edit its points');
}
