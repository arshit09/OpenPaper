/** Where dragged and drawn layers land: the frame under the pointer, their place in it and what they line up with. */
import { FREEFORM_DISPLAY, isPositioned, type NewNode, type NodeRecord, type StyleInput } from '@openpaper/core';
import { camera, getState, setState } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { getView } from '../view-prefs.ts';
import { visibleWorld, type Segment } from './canvas-math.ts';
import { chainOf, elementFor, hitStack, layoutBox, paddingBox, rectsIntersect, viewportRect, worldRectOf, type Point, type Rect } from './geometry.ts';
import { guideLines } from './layout-guides.ts';
import type { Drawing } from './shapes.ts';
import { fitsIn, type SnapTargets } from './snapping.ts';

export const px = (n: number) => `${Math.round(n)}px`;
export const px2 = (n: number) => `${Math.round(n * 100) / 100}px`;

export interface Container {
  id: string;
  node: NodeRecord;
}

/** A frame that lays its children out itself (flex, grid, blocks) rather than by their left/top. */
export function isFlow(container: NodeRecord): boolean {
  return container.component === 'Frame' && container.styles.display !== FREEFORM_DISPLAY;
}

/** The layer is placed by its left/top rather than by its parent's layout. */
export function isPlaced(node: NodeRecord): boolean {
  return isPositioned(node, node.parentId ? getState().doc?.nodes[node.parentId] : undefined);
}

export function pageRoot(): Container | null {
  const s = getState();
  const page = s.doc && s.pageId ? s.doc.pages[s.pageId] : undefined;
  const node = page && s.doc!.nodes[page.rootId];
  return node ? { id: node.id, node } : null;
}

/**
 * Deepest frame (or the page) under a client point that can take new children. For layers being dragged:
 * `skip` are those layers (never dropped into themselves), and only frames with room for `size` count,
 * unless it is `home`, where they already are. `sections`: only the page and its sections, for sections themselves.
 */
export function containerAt(
  clientX: number,
  clientY: number,
  drag?: { skip: ReadonlySet<string>; size: Rect; home: string | null },
  opts: { sections?: boolean } = {}
): Container | null {
  const doc = getState().doc;
  if (!doc) return null;
  for (const id of hitStack(clientX, clientY)) {
    const node = doc.nodes[id];
    if (node?.component !== 'Frame' || (opts.sections && !node.isSection) || chainOf(doc, id).some((n) => n.isLocked || drag?.skip.has(n.id))) continue;
    // Which layers an instance has is up to its component.
    if (node.instance && id !== drag?.home) continue;
    if (drag && id !== drag.home) {
      const r = worldRectOf(id);
      if (!r || !fitsIn(drag.size, r)) continue;
    }
    return { id, node };
  }
  return pageRoot();
}

/** Origin of a container's children in world coordinates (the page = 0,0). */
export function containerOrigin(container: NodeRecord): Point {
  const box = container.component === 'PageRoot' ? null : paddingBox(container.id);
  return box ? { x: box.x, y: box.y } : { x: 0, y: 0 };
}

/** Snapping reaches this far, in screen px. */
export const SNAP_REACH = 6;

/** What a layer inside `container` can line up with: what is on screen next to it, the frame itself and guides. */
export function snapTargets(container: NodeRecord, skip: ReadonlySet<string>): SnapTargets {
  const s = getState();
  const doc = s.doc!;
  const view = visibleWorld(camera(), viewportRect());
  const boxes: Rect[] = [];
  for (const id of container.children) {
    if (skip.has(id) || doc.nodes[id]?.isVisible === false) continue;
    const r = worldRectOf(id);
    if (r && r.width > 0 && r.height > 0 && rectsIntersect(r, view)) boxes.push(r);
  }
  const prefs = getView();
  const guides = prefs.rulers && s.pageId ? doc.pages[s.pageId]?.guides : undefined;
  const x = [...(guides?.x ?? [])];
  const y = [...(guides?.y ?? [])];
  if (prefs.layoutGuides) {
    for (const n of container.component === 'PageRoot' ? [] : chainOf(doc, container.id)) {
      const r = n.layoutGuides?.length ? worldRectOf(n.id) : null;
      if (!r) continue;
      const lines = guideLines(n.layoutGuides!, r);
      x.push(...lines.x);
      y.push(...lines.y);
    }
  }
  return { boxes, frame: container.component === 'PageRoot' ? null : worldRectOf(container.id), x, y };
}

/**
 * Where a layer dropped at `pointer` goes among a flow frame's children, with the line that shows it. `skip`:
 * the layers being moved; the index counts the others.
 */
export function slotIn(container: NodeRecord, skip: ReadonlySet<string>, pointer: Point): { index: number; line: Segment | null } {
  const doc = getState().doc!;
  const el = elementFor(container.id);
  const order = container.children.filter((c) => !skip.has(c));
  if (!el) return { index: order.length, line: null };
  const style = getComputedStyle(el);
  const horizontal = style.display.includes('grid') || (style.display.includes('flex') && style.flexDirection.startsWith('row'));
  const wraps = style.display.includes('grid') || (horizontal && style.flexWrap !== 'nowrap');
  let index = order.length;
  let before: Rect | null = null;
  let last: Rect | null = null;
  for (let i = 0; i < order.length; i++) {
    const r = doc.nodes[order[i]!]?.isVisible === false ? null : worldRectOf(order[i]!);
    if (!r) continue;
    const ahead = !horizontal
      ? pointer.y < r.y + r.height / 2
      : wraps
        ? pointer.y < r.y || (pointer.y < r.y + r.height && pointer.x < r.x + r.width / 2)
        : pointer.x < r.x + r.width / 2;
    if (ahead) {
      index = i;
      before = r;
      break;
    }
    last = r;
  }
  // At the end of a wrapped line, the mark stays on that line rather than jumping to the next one.
  if (wraps && before && last && last.y + last.height <= before.y && pointer.y < before.y) before = null;
  const at = before ?? last;
  if (at) {
    const x = before ? at.x : at.x + at.width;
    const y = before ? at.y : at.y + at.height;
    return { index, line: horizontal ? { x1: x, y1: at.y, x2: x, y2: at.y + at.height } : { x1: at.x, y1: y, x2: at.x + at.width, y2: y } };
  }
  const box = paddingBox(container.id);
  if (!box) return { index, line: null };
  const zoom = camera().zoom;
  const left = box.x + parseFloat(style.paddingLeft);
  const top = box.y + parseFloat(style.paddingTop);
  const inset = 4 / zoom;
  return {
    index,
    line: horizontal
      ? { x1: left, y1: box.y + inset, x2: left, y2: box.y + box.height - inset }
      : { x1: box.x + inset, y1: top, x2: box.x + box.width - inset, y2: top },
  };
}

/** Moves that put `ids`, in order, at `index` among `children` (the index counts the ones that stay). */
export function blockMoves(children: readonly string[], ids: readonly string[], parentId: string, index: number): Array<{ nodeId: string; parentId: string; index: number }> {
  const anchor = children.filter((c) => !ids.includes(c))[index];
  let list = [...children];
  const moves = ids.map((nodeId) => {
    list = list.filter((c) => c !== nodeId);
    const at = anchor === undefined ? list.length : list.indexOf(anchor);
    list.splice(at, 0, nodeId);
    return { nodeId, parentId, index: at };
  });
  return list.every((id, i) => children[i] === id) ? [] : moves;
}

/** Sizes that mean something only next to the frame they were set in. */
const RELATIVE_SIZE = /%|stretch|fill|calc|vw|vh/;
const FLOW_PROPS = ['flexGrow', 'flexShrink', 'flexBasis', 'flex', 'alignSelf', 'justifySelf', 'order', 'gridArea', 'gridColumn', 'gridRow'];

/**
 * Styles for a layer dropped into another container: its place there, and the size it had on screen when that
 * came from the layout it leaves. `moved`: how far it was dragged, in world px.
 */
export function dropStyles(node: NodeRecord, to: NodeRecord, moved: Point): StyleInput {
  const styles: StyleInput = {};
  if (node.styles.position !== undefined) styles.position = null;
  if (isFlow(to)) {
    for (const k of ['left', 'top', 'right', 'bottom']) if (node.styles[k] !== undefined) styles[k] = null;
    return styles;
  }
  const box = layoutBox(node.id);
  const world = worldRectOf(node.id);
  if (!box || !world) return styles;
  const origin = containerOrigin(to);
  // Turned layers turn around their middle, so the middle says where the box is.
  styles.left = px(world.x + world.width / 2 - box.width / 2 + moved.x - origin.x);
  styles.top = px(world.y + world.height / 2 - box.height / 2 + moved.y - origin.y);
  for (const k of ['right', 'bottom']) if (node.styles[k] !== undefined) styles[k] = null;
  const fromFlow = !isPlaced(node);
  for (const [k, size] of [['width', box.width], ['height', box.height]] as const) {
    const own = node.styles[k];
    if (own !== undefined && !RELATIVE_SIZE.test(own)) continue;
    // Text sizes itself, unless the frame it leaves decided where its lines break.
    if (own === undefined && (!fromFlow || (node.component === 'Text' && (k === 'height' || !wrapsText(node.id))))) continue;
    styles[k] = px2(size);
  }
  if (fromFlow) for (const k of FLOW_PROPS) if (node.styles[k] !== undefined) styles[k] = null;
  return styles;
}

function wrapsText(id: string): boolean {
  const el = elementFor(id);
  if (!el) return false;
  const range = document.createRange();
  range.selectNodeContents(el);
  return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
}

/** Put a drawing on the canvas as a vector layer (its box is in world coordinates) and select it. */
export async function placeDrawing(container: Container, drawing: Drawing, label: string): Promise<string | undefined> {
  const { box } = drawing;
  const styles: NonNullable<NewNode['styles']> = { width: px(box.width), height: px(box.height) };
  if (!isFlow(container.node)) {
    const origin = containerOrigin(container.node);
    Object.assign(styles, { left: px(box.x - origin.x), top: px(box.y - origin.y) });
  }
  const result = await command<{ ids: string[] }>({ type: 'createNodes', parentId: container.id, nodes: [{ component: 'SVG', label, svg: drawing.svg, styles }] });
  const id = result.ids[0];
  if (id) setState({ selection: [id] });
  return id;
}
