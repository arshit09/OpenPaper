/** Components: making them, placing instances, and what an instance can do. */
import { componentOf, componentsOf, displayName, instanceAround, instancesOf, isInInstance, pageIdOfNode, readerOf, subtreeOf, type NodeRecord, type PaperDocument } from '@openpaper/core';
import { getState, isReadOnly, setState, showPage } from '../state/store.ts';
import { command, refuseReadOnly } from '../sync/session.ts';
import { notify, reveal, selectedNodes } from './actions.ts';
import { canvasBoxes, chainOf, clientToWorld, layoutBox, viewportRect, type Rect } from './canvas/geometry.ts';
import { containerAt, containerOrigin, isFlow, slotIn, type Container } from './canvas/drop.ts';
import type { Segment } from './canvas/canvas-math.ts';

/** What a layer is to components. */
export function componentKind(doc: PaperDocument, node: NodeRecord): 'component' | 'instance' | null {
  return node.isComponent ? 'component' : node.instance && componentOf(readerOf(doc), node) ? 'instance' : null;
}

/** The component of an instance. */
export const mainOf = (doc: PaperDocument, node: NodeRecord) => componentOf(readerOf(doc), node);

/** The components of the file by name, those a layer can be swapped to or that can be placed. */
export function componentList(doc: PaperDocument): NodeRecord[] {
  return componentsOf(readerOf(doc)).sort((a, b) => displayName(a).localeCompare(displayName(b), undefined, { numeric: true }));
}

/** Something was changed on this instance, or in it. */
export function hasOverrides(doc: PaperDocument, node: NodeRecord): boolean {
  return !!node.instance && subtreeOf(readerOf(doc), node.id).some((n) => n.instance?.changed);
}

/** The layer's place is up to a component: it can't be moved out, reordered or deleted here. */
export const isPinned = (doc: PaperDocument, node: NodeRecord) => isInInstance(readerOf(doc), node);

/** The laid out boxes of layers, for sizes their styles leave open. */
export function boxesOf(nodes: readonly NodeRecord[]): Record<string, Rect> {
  return Object.fromEntries(
    nodes.flatMap((n) => {
      const box = layoutBox(n.id);
      return box ? [[n.id, box]] : [];
    })
  );
}

// What can't be done is said on screen.
const attempt = (cmd: Parameters<typeof command>[0]) => command<{ ids?: string[] }>(cmd).then((r) => r.ids ?? [], () => null);

/** Ctrl+Alt+K: the selected frame becomes a component; other layers are put into a new one. */
export async function createComponent() {
  const nodes = selectedNodes().filter((n) => !n.isLocked);
  if (!nodes.length) return;
  if (nodes.some((n) => n.parentId !== nodes[0]!.parentId)) return notify('component', 'Select layers that are in the same frame');
  const ids = await attempt({ type: 'createComponent', nodeIds: nodes.map((n) => n.id), boxes: boxesOf(nodes) });
  if (!ids) return;
  setState({ selection: ids });
  notify('component', 'Component created. Copies of it follow it, and it is in the Components panel', 3200);
}

/** The instances among the selected layers; for a layer in one, the instance around it. */
export function selectedInstances(): NodeRecord[] {
  const { doc } = getState();
  if (!doc) return [];
  const reader = readerOf(doc);
  const tops = selectedNodes().flatMap((n) => (componentOf(reader, n) ? [n] : (instanceAround(reader, n) ?? [])));
  return [...new Map(tops.map((n) => [n.id, n])).values()];
}

/** Ctrl+Alt+B: instances become ordinary layers. */
export async function detachInstances() {
  const nodes = selectedInstances();
  if (!nodes.length) return notify('component', 'Select an instance to detach it from its component');
  if (await attempt({ type: 'detach', nodeIds: nodes.map((n) => n.id) })) notify('component', nodes.length === 1 ? 'Detached: now an ordinary frame' : `Detached ${nodes.length} instances`);
}

/** A component goes back to being a frame, and its instances to ordinary layers. */
export async function dissolveComponents() {
  const { doc } = getState();
  const nodes = selectedNodes().filter((n) => n.isComponent);
  if (!doc || !nodes.length) return;
  const count = nodes.reduce((sum, n) => sum + instancesOf(readerOf(doc), n.id).length, 0);
  if (await attempt({ type: 'detach', nodeIds: nodes.map((n) => n.id) })) notify('component', count ? `Now an ordinary frame. ${count} instance${count === 1 ? ' was' : 's were'} detached` : 'Now an ordinary frame', 2400);
}

/** Everything changed on the selected instances, or on just the selected layers in one, goes. */
export function resetInstances() {
  const nodes = selectedNodes().filter((n) => n.instance);
  if (!nodes.length) return notify('component', 'Select an instance to reset it');
  void attempt({ type: 'resetInstances', nodeIds: nodes.map((n) => n.id) });
}

export function swapInstances(componentId: string) {
  const nodes = selectedInstances();
  if (nodes.length) void attempt({ type: 'swapInstances', nodeIds: nodes.map((n) => n.id), componentId });
}

/** Show a layer, on whichever page it is. */
export function showLayer(id: string) {
  const { doc } = getState();
  const pageId = doc && pageIdOfNode(readerOf(doc), id);
  if (!pageId) return;
  showPage(pageId);
  setState({ selection: [id] });
  requestAnimationFrame(() => requestAnimationFrame(() => reveal([id], 80)));
}

/** From an instance, or a layer in one, to the layer it follows in the component. */
export function goToComponent() {
  const { doc } = getState();
  const node = selectedNodes()[0];
  if (!doc || !node) return;
  const main = componentOf(readerOf(doc), node) ?? (node.instance && doc.nodes[node.instance.of]);
  if (main) showLayer(main.id);
  else notify('component', node.isComponent ? 'This is the component itself' : 'Select an instance to go to its component');
}

/** Select the instances of the selected component that are on this page. */
export function selectInstances(componentId: string) {
  const { doc, pageId } = getState();
  if (!doc) return;
  const reader = readerOf(doc);
  const ids = instancesOf(reader, componentId).filter((n) => pageIdOfNode(reader, n.id) === pageId).map((n) => n.id);
  if (!ids.length) return notify('component', 'It has no instances on this page');
  setState({ selection: ids });
  reveal(ids, 80);
}

// ---- placing --------------------------------------------------------------------------------------------

/** What a component dragged from the panel carries. */
export const COMPONENT_DRAG = 'application/x-openpaper-component';

/** Where a component dropped at a point of the screen goes. */
export function componentSlot(clientX: number, clientY: number): { container: Container; index?: number; line: Segment | null } | null {
  const container = containerAt(clientX, clientY);
  if (!container) return null;
  return isFlow(container.node) ? { container, ...slotIn(container.node, new Set(), clientToWorld(clientX, clientY)) } : { container, line: null };
}

/** Place an instance: with its middle at a point of the screen, or (from the panel) in the selected frame, else in a free spot on the canvas. */
export async function placeInstance(componentId: string, point?: { x: number; y: number }) {
  const { doc, pageId } = getState();
  const main = doc?.nodes[componentId];
  if (!doc || !pageId || !main) return;
  if (isReadOnly()) return void refuseReadOnly();
  const slot = point && componentSlot(point.x, point.y);
  if (point && !slot) return;
  let at: { x: number; y: number } | undefined;
  if (slot && !isFlow(slot.container.node)) {
    const size = sizeOnCanvas(main);
    const world = clientToWorld(point.x, point.y);
    const origin = containerOrigin(slot.container.node);
    at = { x: Math.round(world.x - origin.x - size.width / 2), y: Math.round(world.y - origin.y - size.height / 2) };
  }
  const picked = selectedNodes();
  const into = !point && picked.length === 1 && picked[0]!.component === 'Frame' && !picked[0]!.instance && !chainOf(doc, picked[0]!.id).some((n) => n.id === main.id || n.isLocked) ? picked[0]!.id : null;
  const parentId = slot?.container.id ?? into ?? doc.pages[pageId]!.rootId;
  const ids = await attempt({ type: 'insertInstance', componentId, parentId, index: slot?.index, at, canvas: canvasBoxes(componentId) });
  if (!ids?.length) return;
  setState({ selection: ids, tool: 'select' });
  requestAnimationFrame(() => requestAnimationFrame(() => reveal(ids, 40)));
}

function sizeOnCanvas(main: NodeRecord): { width: number; height: number } {
  const box = layoutBox(main.id);
  if (box) return box;
  const n = (v: string | undefined) => parseFloat(v ?? '') || 0;
  return { width: n(main.styles.width), height: n(main.styles.height) };
}

/** A component was dropped outside the canvas. */
export function overCanvas(x: number, y: number): boolean {
  const r = viewportRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}
