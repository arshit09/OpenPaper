import { assertOwnLayers, componentOf, copyKeys, followComponent, instanceAround, instancesOf, isInInstance, isPlacement, unlinkOnce } from '../model/components.ts';
import { displayName } from '../model/labels.ts';
import { isCanvas, isFreeform } from '../model/layout.ts';
import { canHaveChildren, duplicateSubtree, OpError, patchStyles } from '../model/ops.ts';
import type { Transaction } from '../model/transaction.ts';
import { ancestorsOf, childrenOf, subtreeOf } from '../model/tree.ts';
import type { LayoutMap, NodeRecord } from '../model/types.ts';
import type { Bounds } from '../vector/path.ts';
import { groupLayers, renameLayer } from './layers.ts';
import { boxOf, type Box, type Placer } from './placement.ts';
import { growSection } from './sections.ts';

/** Making components, and placing and changing their instances. How instances follow is in model/components.ts. */

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

function nodeOf(tx: Transaction, id: string): NodeRecord {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: ${id}`);
  return node;
}

function componentNode(tx: Transaction, id: string): NodeRecord {
  const node = nodeOf(tx, id);
  if (!node.isComponent) throw new OpError(`"${displayName(node)}" is not a component`);
  return node;
}

/**
 * Make a component of layers that share a parent: a single frame becomes one itself, anything else is put into a
 * new frame first. Returns the component's id.
 */
export function createComponent(tx: Transaction, ids: readonly string[], opts: { name?: string; boxes?: Record<string, Bounds> } = {}): string {
  const nodes = [...new Set(ids)].map((id) => nodeOf(tx, id));
  const first = nodes[0];
  if (!first) throw new OpError('Nothing to make a component of');
  for (const node of nodes) {
    if (node.component === 'PageRoot') throw new OpError('A page can’t be a component: pick layers on it');
    if (node.isSection) throw new OpError(`"${displayName(node)}" is a section, which can’t be a component`);
    if (node.isComponent && nodes.length === 1) throw new OpError(`"${displayName(node)}" is a component already`);
    const inner = subtreeOf(tx, node.id).find((n) => n.isComponent);
    if (inner) throw new OpError(`"${displayName(inner)}" is a component, which can’t go into another one: use an instance of it`);
    const outer = ancestorsOf(tx, node.id).find((n) => n.isComponent);
    if (outer) throw new OpError(`"${displayName(node)}" is part of the component "${displayName(outer)}"`);
    assertOwnLayers(tx, tx.getNode(node.parentId!));
  }
  const single = nodes.length === 1 ? first : null;
  const id = single?.component === 'Frame' && !single.instance ? single.id : groupLayers(tx, ids, { label: single ? displayName(single) : 'Component', boxes: opts.boxes });
  if (id !== single?.id && !single) renameLayer(tx, id, nextName(tx));
  if (opts.name) renameLayer(tx, id, opts.name);
  tx.updateNode(id, (n) => {
    // Its name is what people find it by, so it doesn't change with what is in it.
    n.label = displayName(n);
    n.labelIsModified = true;
    n.isComponent = true;
  });
  return id;
}

/** "Component 1", or the next number no component in the file has. */
function nextName(tx: Transaction): string {
  let n = 1;
  for (const node of tx.allNodes()) {
    const m = node.isComponent ? /^Component (\d+)$/.exec(node.label) : null;
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return `Component ${n}`;
}

export interface InsertInstanceOptions {
  parentId: string;
  index?: number;
  /** Where in a freeform parent or on the canvas (default: a free spot, or the frame's middle). */
  at?: { x: number; y: number };
  placer?: Placer;
  layout?: LayoutMap | null;
}

/** Place an instance of a component. Returns its id, and the map from the component's layers to the instance's. */
export function insertInstance(tx: Transaction, componentId: string, opts: InsertInstanceOptions): { rootId: string; idMap: Record<string, string> } {
  const main = componentNode(tx, componentId);
  const parent = nodeOf(tx, opts.parentId);
  if (!canHaveChildren(parent)) throw new OpError(`"${displayName(parent)}" (${parent.component}) can’t have layers in it`);
  if (parent.id === main.id || ancestorsOf(tx, parent.id).some((n) => n.id === main.id)) throw new OpError(`"${displayName(main)}" can't contain an instance of itself`);
  const copy = duplicateSubtree(tx, main.id, parent.id, opts.index ?? parent.children.length);
  tx.updateNode(copy.rootId, (n) => {
    for (const k of Object.keys(n.styles)) if (isPlacement(k)) delete n.styles[k];
    n.isVisible = true;
    n.isLocked = false;
  });
  const size = boxOf(tx, main, opts.layout);
  if (isCanvas(parent)) {
    const spot = opts.at ?? opts.placer?.spot(size.width, size.height, nextTo(tx, main, parent, opts.layout)) ?? { x: 0, y: 0 };
    opts.placer?.placed(copy.rootId);
    patchStyles(tx, copy.rootId, { left: px(spot.x), top: px(spot.y) });
    if (parent.isSection) growSection(tx, parent.id);
  } else if (isFreeform(parent)) {
    const room = boxOf(tx, parent, opts.layout);
    const spot = opts.at ?? { x: Math.max(0, Math.round((room.width - size.width) / 2)), y: Math.max(0, Math.round((room.height - size.height) / 2)) };
    patchStyles(tx, copy.rootId, { left: px(spot.x), top: px(spot.y) });
  }
  return copy;
}

/** On the canvas a component stands on, its instances go beside it. */
function nextTo(tx: Transaction, main: NodeRecord, parent: NodeRecord, layout?: LayoutMap | null): Box | undefined {
  if (main.parentId !== parent.id) return undefined;
  const b = boxOf(tx, main, layout);
  return { minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height };
}

/** Make an instance, or a layer in one, follow its component again in everything. */
export function resetInstance(tx: Transaction, id: string): void {
  const node = nodeOf(tx, id);
  if (!node.instance) throw new OpError(`"${displayName(node)}" is not an instance`);
  for (const n of subtreeOf(tx, id)) if (n.instance?.changed) tx.updateNode(n.id, (d) => (d.instance = { of: n.instance!.of }));
}

/**
 * Turn instances into ordinary layers, and components back into ordinary frames (with which their instances become
 * ordinary layers too). An instance inside another one takes that one with it, since it can't stand apart in it.
 */
export function detach(tx: Transaction, id: string): void {
  const node = nodeOf(tx, id);
  if (node.isComponent) {
    tx.updateNode(id, (n) => delete n.isComponent);
    // Their links have nothing to follow any more.
    for (const n of instancesOf(tx, id)) if (!isInInstance(tx, n)) unlinkOnce(tx, n.id);
    return;
  }
  if (!componentOf(tx, node)) throw new OpError(`"${displayName(node)}" is not an instance`);
  for (let guard = 0; guard < 100 && tx.getNode(id)!.instance; guard++) {
    const around = instanceAround(tx, tx.getNode(id))!;
    unlinkOnce(tx, around.id);
    if (around.id === id) return;
  }
}

/** Where a layer is in an instance, by names, so the same layer can be found in an instance of another component. */
function pathsIn(tx: Transaction, rootId: string): Map<string, NodeRecord> {
  const out = new Map<string, NodeRecord>();
  const visit = (node: NodeRecord, path: string) => {
    out.set(path, node);
    const seen = new Map<string, number>();
    for (const child of childrenOf(tx, node)) {
      // The name the component gave it: that is what two components have in common.
      const source = child.instance ? tx.getNode(child.instance.of) : undefined;
      const name = `${child.component}:${source?.label ?? child.label}`;
      const n = seen.get(name) ?? 0;
      seen.set(name, n + 1);
      visit(child, `${path}/${name}#${n}`);
    }
  };
  visit(tx.getNode(rootId)!, '');
  return out;
}

/** Make an instance one of another component. It stays where it is, and keeps its changes to layers both have. */
export function swapInstance(tx: Transaction, id: string, componentId: string): void {
  const node = nodeOf(tx, id);
  const main = componentNode(tx, componentId);
  if (!componentOf(tx, node)) throw new OpError(`"${displayName(node)}" is not an instance`);
  if (isInInstance(tx, node)) throw new OpError(`"${displayName(node)}" is part of the instance "${displayName(instanceAround(tx, node)!)}": swap it in that component, or detach the instance first`);
  if (node.instance!.of === main.id) return;
  const before = new Map([...pathsIn(tx, id)].filter(([path, n]) => path && n.instance?.changed));
  for (const n of subtreeOf(tx, id)) if (n.id !== id) tx.removeNodeRecord(n.id);
  tx.updateNode(id, (n) => {
    n.children = [];
    n.instance = { ...n.instance, of: main.id };
  });
  followComponent(tx, id);
  if (!before.size) return;
  for (const [path, now] of pathsIn(tx, id)) {
    const changed = before.get(path)?.instance?.changed;
    if (!changed || !now.instance) continue;
    tx.updateNode(now.id, (n) => {
      copyKeys(n, before.get(path)!, changed);
      n.instance = { of: n.instance!.of, changed };
    });
  }
}
