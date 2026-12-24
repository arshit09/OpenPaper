import type { NodeRecord, PaperDocument } from '@openpaper/core';
import { camera, getState } from '../../state/store.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The canvas viewport element (set by Canvas). */
let viewportEl: HTMLElement | null = null;
export function setViewportElement(el: HTMLElement | null) {
  viewportEl = el;
}
export function getViewportElement(): HTMLElement | null {
  return viewportEl;
}

export function viewportRect(): DOMRect {
  return viewportEl?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
}

/** Client (page) coordinates → world coordinates. */
export function clientToWorld(clientX: number, clientY: number): Point {
  const vr = viewportRect();
  const cam = camera();
  return { x: (clientX - vr.left - cam.x) / cam.zoom, y: (clientY - vr.top - cam.y) / cam.zoom };
}

/** World coordinates → viewport-relative screen coordinates. */
export function worldToScreen(p: Point): Point {
  const cam = camera();
  return { x: p.x * cam.zoom + cam.x, y: p.y * cam.zoom + cam.y };
}

// ---- layer elements ------------------------------------------------------------

/** The element rendering each layer, kept by the layer components' refs so lookups never scan the DOM. */
const layerElements = new Map<string, Element>();

/** Ref callback body for the element that renders layer `id` (returns the React 19 ref cleanup). */
export function registerLayer(id: string, el: Element | null): (() => void) | undefined {
  if (!el) return undefined;
  layerElements.set(id, el);
  return () => {
    if (layerElements.get(id) === el) layerElements.delete(id);
  };
}

export function elementFor(id: string): Element | null {
  const el = layerElements.get(id);
  if (el?.isConnected) return el;
  if (import.meta.env.DEV) {
    // Every layer element registers itself; one that didn't would be missed here in production.
    const found = viewportEl?.querySelector(`[data-op-id="${CSS.escape(id)}"]`) ?? null;
    if (found) console.warn(`[openpaper] layer element "${id}" is not registered (registerLayer)`);
    return found;
  }
  return null;
}

/** Copies of layers (drag previews, fading ghosts) are silent: cloneNode doesn't carry a video's `muted`. */
export function muteVideos(root: Element): void {
  const videos = [...(root instanceof HTMLVideoElement ? [root] : []), ...Array.from(root.querySelectorAll('video'))];
  for (const v of videos) {
    v.muted = true;
    v.defaultMuted = true;
  }
}

// ---- layout changes --------------------------------------------------------------

/**
 * Layers can move or resize without React knowing (fonts and images loading, live-build
 * animations, CSS transitions, text being typed). Overlays that track them subscribe here
 * instead of measuring every frame.
 */
const layoutListeners = new Set<() => void>();
let worldEl: HTMLElement | null = null;

export function subscribeLayout(listener: () => void): () => void {
  layoutListeners.add(listener);
  return () => layoutListeners.delete(listener);
}

function notifyLayout() {
  for (const l of layoutListeners) l();
}

/**
 * Marks the box a Lottie layer draws into. The player rewrites its SVG every frame, inside a box
 * of fixed size, so those changes never move a layer and must not keep overlays measuring.
 */
export const LOTTIE_HOST_ATTR = 'data-op-lottie-host';

function movesLayers(records: MutationRecord[]): boolean {
  for (const r of records) {
    const el = r.target instanceof Element ? r.target : r.target.parentElement;
    if (!el?.closest(`[${LOTTIE_HOST_ATTR}]`)) return true;
  }
  return false;
}

/** Watch the canvas for anything that can change layer boxes (set up by Canvas). */
export function watchLayout(viewport: HTMLElement, world: HTMLElement): () => void {
  worldEl = world;
  const mutations = new MutationObserver((records) => {
    if (movesLayers(records)) notifyLayout();
  });
  mutations.observe(world, { attributes: true, childList: true, characterData: true, subtree: true });
  const resize = new ResizeObserver(notifyLayout);
  resize.observe(viewport);
  // Media load events don't bubble; capture them at the world.
  world.addEventListener('load', notifyLayout, true);
  world.addEventListener('loadedmetadata', notifyLayout, true);
  document.fonts?.addEventListener('loadingdone', notifyLayout);
  return () => {
    if (worldEl === world) worldEl = null;
    mutations.disconnect();
    resize.disconnect();
    world.removeEventListener('load', notifyLayout, true);
    world.removeEventListener('loadedmetadata', notifyLayout, true);
    document.fonts?.removeEventListener('loadingdone', notifyLayout);
  };
}

/**
 * Is anything moving layers on the canvas: a finite animation (live build, edits, an entrance), or a
 * looping one of the design that moves one of `ids` (on the layer or an ancestor)? Loops elsewhere
 * don't count, so overlays with nothing to follow still go idle.
 */
export function layoutAnimating(ids: readonly string[] = []): boolean {
  if (!worldEl?.getAnimations) return false;
  const tracked = ids.map(elementFor).filter((el): el is Element => !!el);
  return worldEl.getAnimations({ subtree: true }).some((a) => {
    if (a.playState !== 'running') return false;
    if (Number.isFinite(Number(a.effect?.getComputedTiming().endTime ?? Infinity))) return true;
    const target = (a.effect as KeyframeEffect | null)?.target;
    return !!target && tracked.some((el) => target === el || target.contains(el));
  });
}

/** A node's border box in world coordinates (from the live DOM), or null when not rendered. */
export function worldRectOf(id: string): Rect | null {
  const el = elementFor(id);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0 && !(el as HTMLElement).offsetParent) return null;
  const tl = clientToWorld(r.left, r.top);
  const cam = camera();
  return { x: tl.x, y: tl.y, width: r.width / cam.zoom, height: r.height / cam.zoom };
}

/**
 * A layer's box as laid out, before it is turned or flipped: left/top in its parent and its size. Vector
 * layers have no offsetLeft/offsetWidth, so theirs is read from their computed style.
 */
export function layoutBox(id: string): Rect | null {
  const el = elementFor(id);
  if (!el) return null;
  if (el instanceof HTMLElement) return { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
  const css = getComputedStyle(el);
  const n = (v: string) => parseFloat(v) || 0;
  return { x: n(css.left), y: n(css.top), width: n(css.width), height: n(css.height) };
}

/** A frame's content area (padding box) in world coordinates: where left/top of its children count from. */
export function paddingBox(id: string): Rect | null {
  const el = elementFor(id) as HTMLElement | null;
  const r = worldRectOf(id);
  if (!el || !r) return null;
  return { x: r.x + el.clientLeft, y: r.y + el.clientTop, width: el.clientWidth || r.width, height: el.clientHeight || r.height };
}

/** Viewport-relative screen rect of a node. */
export function screenRectOf(id: string): Rect | null {
  const el = elementFor(id);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const vr = viewportRect();
  return { x: r.left - vr.left, y: r.top - vr.top, width: r.width, height: r.height };
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.width);
    y2 = Math.max(y2, r.y + r.height);
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function rectContains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/** Ids of rendered nodes under a client point, deepest first. */
export function hitStack(clientX: number, clientY: number): string[] {
  const ids: string[] = [];
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const id = (el as HTMLElement).dataset?.opId ?? el.getAttribute?.('data-op-id');
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Ancestor chain from the node up to (excluding) the page root: [node, parent, …, artboard]. */
export function chainOf(doc: PaperDocument, id: string): NodeRecord[] {
  const chain: NodeRecord[] = [];
  let node: NodeRecord | undefined = doc.nodes[id];
  while (node && node.component !== 'PageRoot') {
    chain.push(node);
    node = node.parentId ? doc.nodes[node.parentId] : undefined;
  }
  return chain;
}

/** The chain without the sections around the artboard: they are part of the canvas, not of the design. */
function designChain(doc: PaperDocument, id: string): NodeRecord[] {
  return chainOf(doc, id).filter((n) => !n.isSection);
}

/** Ids of what stands on a page's canvas, sections before what is in them. */
export function onCanvas(doc: PaperDocument, ids: readonly string[]): string[] {
  return ids.flatMap((id) => (doc.nodes[id]?.isSection ? [id, ...onCanvas(doc, doc.nodes[id].children)] : [id]));
}

const OPEN_SIZE = (v: string | undefined) => !/^[\d.]+px$/.test(v ?? '');

/**
 * The boxes of what stands on the canvas, for finding a free spot there: only the browser knows how big a layer
 * is that takes the size of what is in it. Undefined when the styles say it all. `also`: another layer to measure.
 */
export function canvasBoxes(also?: string): Record<string, Rect> | undefined {
  const { doc, pageId } = getState();
  const root = doc && pageId ? doc.nodes[doc.pages[pageId]?.rootId ?? ''] : undefined;
  if (!doc || !root) return undefined;
  const open = (id: string) => OPEN_SIZE(doc.nodes[id]?.styles.width) || OPEN_SIZE(doc.nodes[id]?.styles.height);
  const ids = [...onCanvas(doc, root.children), ...(also ? [also] : [])];
  if (!ids.some(open)) return undefined;
  return Object.fromEntries(
    ids.flatMap((id) => {
      const box = open(id) || doc.nodes[id]?.isSection ? worldRectOf(id) : null;
      return box ? [[id, box]] : [];
    })
  );
}

function isLockedChain(chain: NodeRecord[]): boolean {
  return chain.some((n) => n.isLocked);
}

/**
 * Pick what a click selects, Figma-style:
 *  - deep (⌘/Ctrl): the deepest unlocked node
 *  - otherwise keep the current selection depth: a sibling of the selection when the
 *    hit is inside the selection's parent, else the artboard's direct child (or the
 *    artboard itself when clicking its own background).
 * A section is only picked by its own background.
 */
export function pickTarget(clientX: number, clientY: number, deep: boolean): string | null {
  const s = getState();
  const doc = s.doc;
  if (!doc) return null;
  const stack = hitStack(clientX, clientY).filter((id) => doc.nodes[id]);
  if (!stack.length) return null;
  const hit = stack.find((id) => !isLockedChain(chainOf(doc, id)));
  if (!hit) return null;
  if (deep || doc.nodes[hit]!.isSection) return hit;
  const chain = designChain(doc, hit); // [hit … artboard]

  // Stay at the depth of the current selection when possible.
  for (const selectedId of s.selection) {
    const selected = doc.nodes[selectedId];
    if (!selected) continue;
    const idx = chain.findIndex((n) => n.parentId === selected.parentId && n.id !== selectedId);
    if (idx >= 0) return chain[idx]!.id;
    // Clicking inside the selected node selects its child on the path.
    const inside = chain.findIndex((n) => n.id === selectedId);
    if (inside > 0) return chain[inside - 1]!.id;
    if (inside === 0) return selectedId;
  }
  if (chain.length === 1) return chain[0]!.id; // artboard (or top-level item) itself
  return chain[chain.length - 2]!.id; // direct child of the artboard
}

/** Double-click: drill one level deeper toward the hit node. */
export function drillTarget(clientX: number, clientY: number): string | null {
  const s = getState();
  const doc = s.doc;
  if (!doc) return null;
  const hit = hitStack(clientX, clientY).find((id) => doc.nodes[id]);
  if (!hit) return null;
  if (doc.nodes[hit]!.isSection) return hit;
  const chain = designChain(doc, hit);
  const current = s.selection[0];
  const idx = current ? chain.findIndex((n) => n.id === current) : -1;
  if (idx > 0) return chain[idx - 1]!.id;
  return idx === 0 ? hit : (chain[chain.length - 2] ?? chain[0])!.id;
}
