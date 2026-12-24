import { FREEFORM_DISPLAY, isCanvas, isInInstance, readerOf, type NewNode, type NodeRecord, type StyleInput } from '@openpaper/core';
import { camera, getState, isReadOnly, picksLayers, setCamera, setState } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { notify } from '../actions.ts';
import { rememberCopies } from '../copies.ts';
import { getView, setView } from '../view-prefs.ts';
import { fitCamera, lockAxis, type Segment } from './canvas-math.ts';
import {
  blockMoves,
  containerAt,
  containerOrigin,
  dropStyles,
  isFlow,
  isPlaced,
  pageRoot,
  placeDrawing,
  px,
  px2,
  slotIn,
  SNAP_REACH,
  snapTargets,
  type Container,
} from './drop.ts';
import {
  chainOf,
  clientToWorld,
  drillTarget,
  elementFor,
  hitStack,
  layoutBox,
  pickTarget,
  rectContains,
  rectsIntersect,
  unionRects,
  viewportRect,
  worldRectOf,
  type Point,
  type Rect,
} from './geometry.ts';
import { finishPen, penActive, penDown, penMove, penUp } from './pen.ts';
import { startVector, vectorActive, vectorCancel, vectorDoubleClick, vectorDown, vectorHover, vectorMove, vectorUp } from './vector-edit.ts';
import { lineDrawing, polygonSvg, snapDirection } from './shapes.ts';
import { edgeView, moveBox, NO_SNAP, snapEdges, snapMove, snapPoint, snapView, type SnapTargets, type SnapView } from './snapping.ts';
import {
  formatRadii,
  handleDirection,
  normalizeAngle,
  parseRadii,
  placeInGroup,
  resizeGroupBox,
  resizeOffset,
  resizeSize,
  rotate,
  rotationOf,
  turnAround,
  turnBetween,
  type Radii,
} from './transform.ts';

/** Ephemeral gesture state rendered by the overlay. */
export interface GestureView {
  marquee: Rect | null;
  draw: Rect | null;
  pencil: Point[] | null;
  /** The line or arrow being drawn. */
  line: { from: Point; to: Point; arrow: boolean } | null;
  dropLine: Segment | null;
  /** The other frame a dragged layer would drop into. */
  dropTarget: string | null;
  /** What the layer lines up with right now. */
  snap: SnapView;
  /** Shown in place of the selection's size: the angle while rotating, the radius while rounding corners. */
  label: string | null;
}

const NO_GESTURE: GestureView = { marquee: null, draw: null, pencil: null, line: null, dropLine: null, dropTarget: null, snap: NO_SNAP, label: null };
let gestureView = NO_GESTURE;
const gestureListeners = new Set<() => void>();
export function getGestureView() {
  return gestureView;
}
export function subscribeGesture(l: () => void) {
  gestureListeners.add(l);
  return () => gestureListeners.delete(l);
}
export function setGesture(patch: Partial<GestureView>) {
  if ((Object.keys(patch) as Array<keyof GestureView>).every((k) => gestureView[k] === patch[k])) return;
  gestureView = { ...gestureView, ...patch };
  for (const l of gestureListeners) l();
}

/** Spring-loaded keys and pointer modes that change what the canvas does. */
export interface KeyModes {
  /** Space held: dragging pans. */
  space: boolean;
  /** Z (or Ctrl+Space) held: click zooms in, Alt+click out, drag zooms to an area. */
  zoom: boolean;
  /** Alt held: measure distances, Alt-drag duplicates, Alt-resize from the center. */
  alt: boolean;
  /** A pan drag is in progress. */
  panning: boolean;
}

let modes: KeyModes = { space: false, zoom: false, alt: false, panning: false };
const modeListeners = new Set<() => void>();
export function getModes() {
  return modes;
}
export function subscribeModes(l: () => void) {
  modeListeners.add(l);
  return () => modeListeners.delete(l);
}
export function setModes(patch: Partial<KeyModes>) {
  if ((Object.keys(patch) as Array<keyof KeyModes>).every((k) => modes[k] === patch[k])) return;
  modes = { ...modes, ...patch };
  for (const l of modeListeners) l();
}

/** Tool visuals drawn by ZoomOverlay, DragGhost and MeasureOverlay. */
export interface ToolView {
  /** Zoom tool brush in viewport-relative screen px. */
  zoomRect: Rect | null;
  /**
   * Alt-drag: copies of `ids` follow the pointer by (dx, dy) world px; a `flow` copy drops into a slot.
   * `move`: not copies but the layers themselves, on their way into another frame (theirs may clip them).
   */
  clone: { ids: string[]; dx: number; dy: number; flow: boolean; move?: boolean } | null;
}

let toolView: ToolView = { zoomRect: null, clone: null };
const toolListeners = new Set<() => void>();
export function getToolView() {
  return toolView;
}
export function subscribeToolView(l: () => void) {
  toolListeners.add(l);
  return () => toolListeners.delete(l);
}
function setToolView(patch: Partial<ToolView>) {
  toolView = { ...toolView, ...patch };
  for (const l of toolListeners) l();
}

export let spaceHeld = false;
export function setSpaceHeld(v: boolean) {
  spaceHeld = v;
  setModes({ space: v });
}

const DRAG_THRESHOLD = 3;

/** The parts of a pointer event gestures read (a modifier change replays the last position). */
export interface PointerLike {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

let lastPointer: PointerLike | null = null;
function remember(e: PointerLike) {
  lastPointer = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
}

// ---------------------------------------------------------------------------

type MoveItem = { id: string; left: number; top: number; placed: boolean };

/** A layer whose box a handle changes. */
interface BoxItem {
  id: string;
  node: NodeRecord;
  /** As laid out, before it is turned. */
  box: Rect;
  world: Rect;
  angle: number;
  placed: boolean;
}

/** What a handle makes of a layer. `factor`: scaled with everything in it. */
interface BoxChange {
  width?: number;
  height?: number;
  left?: number;
  top?: number;
  factor?: number;
}

type Gesture =
  | { kind: 'pan'; startX: number; startY: number; camX: number; camY: number }
  | {
      kind: 'press';
      startX: number;
      startY: number;
      targetId: string | null;
      shift: boolean;
      wasSelected: boolean;
      /** Ctrl held on an empty spot: dragging selects layers inside frames. */
      deep: boolean;
      /** What Shift adds a marquee to. */
      additive: string[];
      /** A section whose background was pressed: a click picks it, a drag is a marquee in it. */
      section?: string;
    }
  | {
      kind: 'move';
      startX: number;
      startY: number;
      items: MoveItem[];
      skip: Set<string>;
      /** The frame all of them are in, if it is the same one. */
      home: Container | null;
      /** They are part of an instance, which decides their place; a copy can go elsewhere. */
      pinned: boolean;
      /** The pointer was over `home` when the drag began (a layer can stick out of its frame). */
      fromInside: boolean;
      box: Rect;
      /** Where they go when dropped now, and the place among the children of a flow frame. */
      to: Container | null;
      slot: number | null;
      /** Alt held: the originals stay and copies follow the pointer. */
      clone: boolean;
      dx: number;
      dy: number;
      targets: Map<string, SnapTargets>;
    }
  | { kind: 'marquee'; start: Point; additive: string[]; scopeParentId: string | null; deep: Array<{ id: string; rect: Rect }> | null }
  | {
      kind: 'draw';
      tool: 'frame' | 'section' | 'rectangle' | 'ellipse' | 'polygon' | 'star' | 'text';
      start: Point;
      container: Container;
      targets: SnapTargets;
      rect: Rect | null;
      last: Point;
    }
  | { kind: 'line'; arrow: boolean; from: Point; to: Point; container: Container; targets: SnapTargets; last: Point }
  | { kind: 'pen' }
  | { kind: 'vector' }
  | { kind: 'pencil'; points: Point[]; container: Container }
  | {
      kind: 'resize';
      items: BoxItem[];
      handle: ResizeHandle;
      startX: number;
      startY: number;
      /** What the handle sits on: the layer, or all of them together. */
      box: Rect;
      /** The Scale tool: everything in the layers grows with them. */
      scale: boolean;
      targets: SnapTargets | null;
      result: Map<string, BoxChange> | null;
      /** What stands in the sections being resized, which stays where it is on the canvas. */
      held: Array<{ id: string; section: string; x: number; y: number }>;
    }
  | { kind: 'rotate'; items: Array<BoxItem & { own: number }>; center: Point; start: Point; turn: number }
  | { kind: 'radius'; item: BoxItem; corner: number; startX: number; startY: number; from: Radii; to: Radii | null }
  | { kind: 'zoom'; startX: number; startY: number };

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type Resize = Extract<Gesture, { kind: 'resize' }>;
type Move = Extract<Gesture, { kind: 'move' }>;

function boxItems(ids: readonly string[]): BoxItem[] {
  const doc = getState().doc;
  return ids.flatMap((id): BoxItem[] => {
    const node = doc?.nodes[id];
    const box = layoutBox(id);
    const world = worldRectOf(id);
    return node && !node.isLocked && box && world ? [{ id, node, box, world, angle: rotationOf(node.styles), placed: isPlaced(node) }] : [];
  });
}

/** Lines up with layers and guides unless that is turned off, or Ctrl is held. */
const snaps = (e: PointerLike) => getView().snap && !e.ctrlKey && !e.metaKey;
const reach = () => SNAP_REACH / camera().zoom;

/** The frame every one of the layers is in. */
function commonParent(nodes: NodeRecord[]): Container | null {
  const parentId = nodes[0]?.parentId;
  const node = parentId ? getState().doc?.nodes[parentId] : undefined;
  return node && nodes.every((n) => n.parentId === parentId) ? { id: node.id, node } : null;
}

/** Begin resizing (or, with the Scale tool, scaling) layers from one of their handles. */
export function startResize(e: PointerEvent, ids: readonly string[], handle: ResizeHandle) {
  if (isReadOnly() || e.button !== 0) return;
  let items = boxItems(ids);
  // Together they change as one box, which layers in a flex layout have no part in.
  if (ids.length > 1) items = items.filter((i) => i.placed);
  const box = unionRects(items.map((i) => i.world));
  if (!box) return;
  const home = commonParent(items.map((i) => i.node));
  remember(e);
  gesture = {
    kind: 'resize',
    items,
    handle,
    startX: e.clientX,
    startY: e.clientY,
    box,
    scale: getState().tool === 'scale',
    targets: home && items.every((i) => i.placed) ? snapTargets(home.node, new Set(ids)) : null,
    result: null,
    held: getState().tool === 'scale' ? [] : items.filter((i) => i.node.isSection).flatMap(heldIn),
  };
}

function heldIn(section: BoxItem): Resize['held'] {
  return section.node.children.flatMap((id) => {
    const at = layoutBox(id);
    return at ? [{ id, section: section.id, x: at.x, y: at.y }] : [];
  });
}

/** Begin turning layers around their middle. */
export function startRotate(e: PointerEvent, ids: readonly string[]) {
  if (isReadOnly() || e.button !== 0) return;
  const items = boxItems(ids).map((i) => ({ ...i, own: rotationOf({ rotate: i.node.styles.rotate }) }));
  const box = unionRects(items.map((i) => i.world));
  if (!box) return;
  remember(e);
  gesture = { kind: 'rotate', items, center: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, start: clientToWorld(e.clientX, e.clientY), turn: 0 };
}

/** Begin rounding corners from the handle inside one (0 top-left, clockwise). */
export function startRadius(e: PointerEvent, id: string, corner: number) {
  const item = isReadOnly() || e.button !== 0 ? undefined : boxItems([id])[0];
  const from = item && parseRadii(item.node.styles);
  if (!item || !from) return;
  remember(e);
  gesture = { kind: 'radius', item, corner, startX: e.clientX, startY: e.clientY, from, to: null };
}

/** Pressing an artboard's label selects it and lets you drag it. */
export function pressNode(e: PointerEvent, id: string) {
  const s = getState();
  remember(e);
  gesture = { kind: 'press', startX: e.clientX, startY: e.clientY, targetId: id, shift: e.shiftKey, wasSelected: s.selection.includes(id), deep: false, additive: [] };
  if (e.shiftKey) setState({ selection: s.selection.includes(id) ? s.selection : [...s.selection, id] });
  else if (!s.selection.includes(id)) setState({ selection: [id] });
}

const middle = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** New boxes for the layers a handle is dragging. Shift keeps the proportions, Alt the middle; the Scale tool always does the first. */
function resized(g: Resize, e: PointerLike): { changes: Map<string, BoxChange>; snap: SnapView } {
  const zoom = camera().zoom;
  const { sx, sy } = handleDirection(g.handle);
  const d = { x: (e.clientX - g.startX) / zoom, y: (e.clientY - g.startY) / zoom };
  const opts = { keepRatio: e.shiftKey || g.scale, fromCenter: e.altKey };
  const changes = new Map<string, BoxChange>();
  const single = g.items.length === 1 ? g.items[0]! : null;
  const angle = single?.angle ?? 0;
  const targets = g.targets && !angle && !opts.keepRatio && !opts.fromCenter && snaps(e) ? g.targets : null;
  let snap = NO_SNAP;

  if (single) {
    const { box, world } = single;
    let size = resizeSize(box, sx, sy, rotate(d, -angle), opts);
    if (targets) {
      const off = resizeOffset(box, size, sx, sy, 0, false);
      const to = snapEdges({ x: world.x + off.x, y: world.y + off.y, ...size }, sx, sy, targets, reach());
      snap = edgeView(to, sx, sy, targets);
      size = { width: to.width, height: to.height };
    }
    size = { width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)) };
    const factor = g.scale ? (sx || !sy ? size.width / box.width : size.height / box.height) : undefined;
    if (factor) size = { width: box.width * factor, height: box.height * factor };
    const off = resizeOffset(box, size, sx, sy, angle, opts.fromCenter);
    const change: BoxChange = factor ? { factor } : {};
    if (!factor && (sx || opts.keepRatio)) change.width = size.width;
    if (!factor && (sy || opts.keepRatio)) change.height = size.height;
    if (single.placed) Object.assign(change, { left: box.x + off.x, top: box.y + off.y });
    changes.set(single.id, change);
    return { changes, snap };
  }

  let to = resizeGroupBox(g.box, sx, sy, d, opts);
  if (targets) {
    to = snapEdges(to, sx, sy, targets, reach());
    snap = edgeView(to, sx, sy, targets);
  }
  const factor = to.width / g.box.width;
  for (const i of g.items) {
    const next = placeInGroup(i.world, g.box, to);
    const from = middle(i.world);
    const at = middle(next);
    const change: BoxChange = {};
    let { width, height } = i.box;
    if (g.scale) {
      change.factor = factor;
      width *= factor;
      height *= factor;
    } else if (!i.angle) {
      // Text keeps finding its own size; a turned layer keeps its shape and only moves along.
      if (i.node.component !== 'Text' || i.node.styles.width !== undefined) change.width = width = Math.max(1, Math.round(next.width));
      if (i.node.component !== 'Text' || i.node.styles.height !== undefined) change.height = height = Math.max(1, Math.round(next.height));
    }
    const sized = change.width !== undefined || change.factor !== undefined;
    // By the corner rather than the middle, so layers side by side stay side by side in whole pixels.
    change.left = i.angle || !sized ? i.box.x + (at.x - from.x) - (width - i.box.width) / 2 : i.box.x + (next.x - i.world.x);
    change.top = i.angle || !sized ? i.box.y + (at.y - from.y) - (height - i.box.height) / 2 : i.box.y + (next.y - i.world.y);
    changes.set(i.id, change);
  }
  return { changes, snap };
}

/** CSS that shows a change before it is made. Scaling only stretches the picture; the layers in it change on release. */
function previewOf(i: BoxItem, c: BoxChange): Record<string, string> {
  const css: Record<string, string> = {};
  if (c.width !== undefined) css.width = px(c.width);
  if (c.height !== undefined) css.height = px(c.height);
  let { left, top } = c;
  if (c.factor) {
    css.scale = String(c.factor);
    // `scale` grows around the middle, not from left/top.
    if (left !== undefined) left += (i.box.width * (c.factor - 1)) / 2;
    if (top !== undefined) top += (i.box.height * (c.factor - 1)) / 2;
  }
  if (left !== undefined) Object.assign(css, { left: px2(left), right: 'auto' });
  if (top !== undefined) Object.assign(css, { top: px2(top), bottom: 'auto' });
  return css;
}

/** Where the layers of a section go in it when its left or top edge moves. */
function heldStill(g: Resize): Array<{ id: string; left: number; top: number }> {
  return g.held.flatMap(({ id, section, x, y }) => {
    const from = g.items.find((i) => i.id === section)!.box;
    const to = g.result?.get(section);
    const dx = (to?.left ?? from.x) - from.x;
    const dy = (to?.top ?? from.y) - from.y;
    return dx || dy ? [{ id, left: x - dx, top: y - dy }] : [];
  });
}

const place = (node: NodeRecord, left: number | undefined, top: number | undefined, unit: (n: number) => string): StyleInput => ({
  ...(left !== undefined ? { left: unit(left), ...(node.styles.right !== undefined ? { right: null } : {}) } : {}),
  ...(top !== undefined ? { top: unit(top), ...(node.styles.bottom !== undefined ? { bottom: null } : {}) } : {}),
});

function commitResize(g: Resize) {
  const changes = g.items.flatMap((i) => (g.result?.get(i.id) ? [{ i, c: g.result.get(i.id)! }] : []));
  if (!changes.length) return;
  // Whole pixels, except where turning or scaling needs the fractions to keep the other side still.
  const unit = (i: BoxItem) => (i.angle || g.scale ? px2 : px);
  const done = g.scale
    ? command({ type: 'scale', items: changes.map(({ i, c }) => ({ nodeId: i.id, factor: c.factor ?? 1, styles: place(i.node, c.left, c.top, unit(i)) })) })
    : command({
        type: 'updateStyles',
        updates: [
          ...changes.map(({ i, c }) => ({
            nodeIds: [i.id],
            styles: { ...(c.width !== undefined ? { width: px(c.width) } : {}), ...(c.height !== undefined ? { height: px(c.height) } : {}), ...place(i.node, c.left, c.top, unit(i)) },
          })),
          ...heldStill(g).map(({ id, left, top }) => ({ nodeIds: [id], styles: { left: px(left), top: px(top), right: null, bottom: null } })),
        ],
      });
  void done.finally(() => setState({ transient: {} }));
}

/** Each layer's own turn and, when several turn together, where its middle goes. */
function turned(g: Extract<Gesture, { kind: 'rotate' }>, i: BoxItem & { own: number }): { rotate: string; left?: number; top?: number } {
  const out: { rotate: string; left?: number; top?: number } = { rotate: `${Math.round(normalizeAngle(i.own + g.turn) * 100) / 100}deg` };
  if (g.items.length > 1 && i.placed) {
    const from = middle(i.world);
    const to = turnAround(from, g.center, g.turn);
    out.left = i.box.x + to.x - from.x;
    out.top = i.box.y + to.y - from.y;
  }
  return out;
}

function commitRotate(g: Extract<Gesture, { kind: 'rotate' }>) {
  if (!g.turn) return setState({ transient: {} });
  const updates = g.items.map((i) => {
    const t = turned(g, i);
    return { nodeIds: [i.id], styles: { rotate: t.rotate === '0deg' ? null : t.rotate, ...place(i.node, t.left, t.top, px2) } as StyleInput };
  });
  void command({ type: 'updateStyles', updates }).finally(() => setState({ transient: {} }));
}

const CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'];

function commitRadius(g: Extract<Gesture, { kind: 'radius' }>) {
  if (!g.to) return;
  const styles: StyleInput = { borderRadius: g.to.every((n) => n === 0) ? null : formatRadii(g.to) };
  for (const k of CORNERS) if (g.item.node.styles[k] !== undefined) styles[k] = null;
  void command({ type: 'updateStyles', updates: [{ nodeIds: [g.item.id], styles }] }).finally(() => setState({ transient: {} }));
}

/** Shift draws a square; Alt draws from the center. */
function drawRect(g: Extract<Gesture, { kind: 'draw' }>, p: Point, e: PointerLike): Rect {
  let dx = p.x - g.start.x;
  let dy = p.y - g.start.y;
  if (e.shiftKey) {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * size;
    dy = (dy < 0 ? -1 : 1) * size;
  }
  if (e.altKey) return { x: g.start.x - Math.abs(dx), y: g.start.y - Math.abs(dy), width: Math.abs(dx) * 2, height: Math.abs(dy) * 2 };
  return normRect(g.start, { x: g.start.x + dx, y: g.start.y + dy });
}

let gesture: Gesture | null = null;

/** The gesture in progress, if any (overlays hide or adapt while dragging). */
export function gestureKind(): Gesture['kind'] | null {
  return gesture?.kind ?? null;
}

export function onPointerDown(e: PointerEvent) {
  const s = getState();
  if (!s.doc || !s.pageId) return;
  if (s.editingTextId) return;
  if (getView().guide) setView({ guide: null });
  const cam = camera();
  remember(e);

  if (e.button === 1 || s.tool === 'hand' || modes.space) {
    gesture = { kind: 'pan', startX: e.clientX, startY: e.clientY, camX: cam.x, camY: cam.y };
    setModes({ panning: true });
    return;
  }
  if (e.button !== 0) return;
  if (modes.zoom) {
    gesture = { kind: 'zoom', startX: e.clientX, startY: e.clientY };
    return;
  }
  if (vectorActive()) {
    if (vectorDown(e)) gesture = { kind: 'vector' };
    return;
  }
  const world = clientToWorld(e.clientX, e.clientY);

  // An older version can be looked through and selected, not drawn on.
  const tool = isReadOnly() ? 'select' : s.tool;
  switch (tool) {
    case 'frame':
    case 'section':
    case 'rectangle':
    case 'ellipse':
    case 'polygon':
    case 'star':
    case 'text': {
      const container = containerAt(e.clientX, e.clientY, undefined, { sections: tool === 'section' });
      if (!container) return;
      const targets = snapTargets(container.node, new Set());
      const start = drawPoint(world, targets, e);
      gesture = { kind: 'draw', tool, start, container, targets, rect: null, last: world };
      return;
    }
    case 'line':
    case 'arrow': {
      const container = containerAt(e.clientX, e.clientY);
      if (!container) return;
      const targets = snapTargets(container.node, new Set());
      const from = drawPoint(world, targets, e);
      gesture = { kind: 'line', arrow: tool === 'arrow', from, to: from, container, targets, last: world };
      return;
    }
    case 'pen': {
      const container = penActive() ? pageRoot() : containerAt(e.clientX, e.clientY);
      if (!container) return;
      gesture = { kind: 'pen' };
      penDown(world, container, e.shiftKey);
      return;
    }
    case 'pencil': {
      const container = containerAt(e.clientX, e.clientY);
      if (!container) return;
      gesture = { kind: 'pencil', points: [world], container };
      setGesture({ pencil: [world] });
      return;
    }
    case 'comment': {
      const target = pickTarget(e.clientX, e.clientY, true);
      setState({ rightTab: 'comments', focusedThreadId: null, pendingComment: { nodeId: target, world }, tool: 'select' });
      return;
    }
    default: {
      const deep = e.metaKey || e.ctrlKey;
      const picked = pickTarget(e.clientX, e.clientY, deep);
      let targetId = picked;
      // Pressing the empty background of an artboard (or, with Ctrl, of any frame) starts a marquee instead.
      if (targetId && !s.selection.includes(targetId)) {
        const node = s.doc.nodes[targetId];
        const parent = node?.parentId ? s.doc.nodes[node.parentId] : undefined;
        if (node?.component === 'Frame' && node.children.length > 0 && (deep || isCanvas(parent))) {
          if (hitStack(e.clientX, e.clientY)[0] === targetId) targetId = null;
        }
      }
      gesture = {
        kind: 'press',
        startX: e.clientX,
        startY: e.clientY,
        targetId,
        shift: e.shiftKey,
        wasSelected: !!targetId && s.selection.includes(targetId),
        deep,
        additive: e.shiftKey ? s.selection : [],
        ...(picked && !targetId && s.doc.nodes[picked]?.isSection ? { section: picked } : {}),
      };
      // Ctrl+click on a frame's background still picks that frame; only dragging from it is a marquee.
      if (deep && picked && !targetId) {
        setState({ selection: e.shiftKey ? [...s.selection, picked] : [picked] });
        return;
      }
      if (targetId && !e.shiftKey && !s.selection.includes(targetId)) setState({ selection: [targetId] });
      if (targetId && e.shiftKey && !s.selection.includes(targetId)) setState({ selection: [...s.selection, targetId] });
      if (!targetId && !e.shiftKey) setState({ selection: [] });
    }
  }
}

export function onPointerMove(e: PointerLike) {
  const s = getState();
  remember(e);
  if (!gesture) {
    if (vectorActive()) return vectorHover(e);
    if (penActive()) penMove(clientToWorld(e.clientX, e.clientY), e.shiftKey);
    if (picksLayers(s.tool) && !modes.space && !modes.zoom) {
      const hover = pickTarget(e.clientX, e.clientY, e.metaKey || e.ctrlKey);
      if (hover !== s.hoverId) setState({ hoverId: hover });
    }
    return;
  }
  const cam = camera();
  switch (gesture.kind) {
    case 'pan':
      setCamera({ ...cam, x: gesture.camX + (e.clientX - gesture.startX), y: gesture.camY + (e.clientY - gesture.startY) });
      return;
    case 'zoom': {
      const vr = viewportRect();
      const a = { x: gesture.startX - vr.left, y: gesture.startY - vr.top };
      const b = { x: e.clientX - vr.left, y: e.clientY - vr.top };
      setToolView({ zoomRect: Math.hypot(b.x - a.x, b.y - a.y) < DRAG_THRESHOLD ? null : normRect(a, b) });
      return;
    }
    case 'press': {
      if (Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) < DRAG_THRESHOLD) return;
      if (gesture.targetId && isReadOnly()) return;
      if (gesture.targetId) startMove(gesture);
      else {
        const start = clientToWorld(gesture.startX, gesture.startY);
        const scopeNode = scopeParentFor(gesture.startX, gesture.startY);
        gesture = { kind: 'marquee', start, additive: gesture.additive, scopeParentId: scopeNode, deep: gesture.deep ? layersInside() : null };
      }
      onPointerMove(e);
      return;
    }
    case 'move':
      dragMove(gesture, e);
      return;
    case 'marquee': {
      const p = clientToWorld(e.clientX, e.clientY);
      const rect = normRect(gesture.start, p);
      setGesture({ marquee: rect });
      const doc = s.doc!;
      const page = doc.pages[s.pageId!]!;
      const scope = gesture.scopeParentId ? doc.nodes[gesture.scopeParentId] : doc.nodes[page.rootId];
      const hits = gesture.deep
        ? gesture.deep.filter((l) => rectsIntersect(l.rect, rect)).map((l) => l.id)
        : touched(scope?.children ?? [], rect);
      const selection = [...new Set([...gesture.additive, ...hits])];
      // Unchanged most moves: a new array would re-render the panels and overlays for nothing.
      if (selection.length !== s.selection.length || selection.some((id, i) => id !== s.selection[i])) setState({ selection });
      return;
    }
    case 'draw': {
      const g = gesture;
      const p = clientToWorld(e.clientX, e.clientY);
      // Space held: the whole shape moves along instead of growing.
      if (modes.space) g.start = { x: g.start.x + p.x - g.last.x, y: g.start.y + p.y - g.last.y };
      g.last = p;
      const free = e.shiftKey || e.altKey || modes.space;
      const at = free ? p : drawPoint(p, g.targets, e);
      g.rect = drawRect(g, at, e);
      setGesture({ draw: g.rect, snap: !free && snaps(e) ? edgeView(g.rect, at.x < g.start.x ? -1 : 1, at.y < g.start.y ? -1 : 1, g.targets) : NO_SNAP });
      return;
    }
    case 'line': {
      const g = gesture;
      const p = clientToWorld(e.clientX, e.clientY);
      if (modes.space) g.from = { x: g.from.x + p.x - g.last.x, y: g.from.y + p.y - g.last.y };
      g.last = p;
      g.to = e.shiftKey ? snapDirection(g.from, p) : modes.space ? p : drawPoint(p, g.targets, e);
      setGesture({ line: { from: g.from, to: g.to, arrow: g.arrow } });
      return;
    }
    case 'pen':
      penMove(clientToWorld(e.clientX, e.clientY), e.shiftKey);
      return;
    case 'vector':
      vectorMove(e);
      return;
    case 'pencil': {
      const p = clientToWorld(e.clientX, e.clientY);
      const last = gesture.points[gesture.points.length - 1]!;
      if (Math.hypot(p.x - last.x, p.y - last.y) * cam.zoom < 1.5) return;
      gesture.points.push(p);
      setGesture({ pencil: [...gesture.points] });
      return;
    }
    case 'resize': {
      const g = gesture;
      const { changes, snap } = resized(g, e);
      g.result = changes;
      const held = heldStill(g).map(({ id, left, top }) => [id, { left: px(left), top: px(top), right: 'auto', bottom: 'auto' }] as const);
      setState({ transient: Object.fromEntries([...held, ...g.items.map((i) => [i.id, previewOf(i, changes.get(i.id)!)] as const)]) });
      const only = g.items.length === 1 ? g.items[0]! : null;
      const f = only && g.scale ? changes.get(only.id)?.factor : undefined;
      setGesture({ snap, label: f ? `${Math.round(only!.box.width * f)} × ${Math.round(only!.box.height * f)}` : null });
      return;
    }
    case 'rotate': {
      const g = gesture;
      const only = g.items.length === 1 ? g.items[0]! : null;
      g.turn = turnBetween(g.center, g.start, clientToWorld(e.clientX, e.clientY), only?.angle ?? 0, e.shiftKey ? 15 : null);
      const transient: Record<string, Record<string, string>> = {};
      for (const i of g.items) {
        const t = turned(g, i);
        transient[i.id] = { rotate: t.rotate, ...(t.left !== undefined ? { left: px2(t.left), top: px2(t.top!), right: 'auto', bottom: 'auto' } : {}) };
      }
      setState({ transient });
      setGesture({ label: `${Math.round(normalizeAngle((only?.angle ?? 0) + g.turn))}°` });
      return;
    }
    case 'radius': {
      const g = gesture;
      const d = rotate({ x: (e.clientX - g.startX) / cam.zoom, y: (e.clientY - g.startY) / cam.zoom }, -g.item.angle);
      const inX = g.corner === 0 || g.corner === 3 ? 1 : -1;
      const inY = g.corner < 2 ? 1 : -1;
      const most = Math.min(g.item.box.width, g.item.box.height) / 2;
      const radius = Math.round(Math.min(most, Math.max(0, Math.min(most, g.from[g.corner]!) + (d.x * inX + d.y * inY) / 2)));
      // Alt rounds this corner alone.
      g.to = g.from.map((r, i) => (!e.altKey || i === g.corner ? radius : r)) as Radii;
      const clear = Object.fromEntries(CORNERS.map((k, i) => [k, `${g.to![i]}px`]));
      setState({ transient: { [g.item.id]: { borderRadius: formatRadii(g.to), ...clear } } });
      setGesture({ label: `Radius ${radius}` });
      return;
    }
  }
}

/** The point a shape is drawn from or to: on an edge or guide close by, else on a whole pixel. */
function drawPoint(p: Point, targets: SnapTargets, e: PointerLike): Point {
  const at = snaps(e) ? snapPoint(p, targets, reach()) : p;
  return { x: at.x === p.x ? Math.round(p.x) : at.x, y: at.y === p.y ? Math.round(p.y) : at.y };
}

/** Everything on the page a marquee can pick inside frames: the layers that hold no others. */
function layersInside(): Array<{ id: string; rect: Rect }> {
  const doc = getState().doc!;
  const out: Array<{ id: string; rect: Rect }> = [];
  const walk = (id: string) => {
    const n = doc.nodes[id];
    if (!n || n.isLocked || !n.isVisible) return;
    if (n.children.length) return n.children.forEach(walk);
    const rect = worldRectOf(id);
    if (rect) out.push({ id, rect });
  };
  pageRoot()?.node.children.forEach(walk);
  return out;
}

/** What a marquee touches among these layers. A section it doesn't enclose is only where the artboards in it stand. */
function touched(ids: readonly string[], rect: Rect): string[] {
  const { nodes } = getState().doc!;
  return ids.flatMap((id) => {
    const n = nodes[id];
    const r = worldRectOf(id);
    if (!n || !r || n.isLocked || !rectsIntersect(r, rect)) return [];
    return n.isSection && !rectContains(rect, r) ? touched(n.children, rect) : [id];
  });
}

/** One step of dragging layers: into another frame, to another place in a layout, or along what they line up with. */
function dragMove(g: Move, e: PointerLike) {
  const zoom = camera().zoom;
  let dx = (e.clientX - g.startX) / zoom;
  let dy = (e.clientY - g.startY) / zoom;
  if (e.shiftKey) ({ dx, dy } = lockAxis(dx, dy));
  const pointer = { x: g.startX + dx * zoom, y: g.startY + dy * zoom };
  g.clone = e.altKey;

  // The frame under the pointer takes them, unless Space is held to keep them where they are.
  const { home } = g;
  const stay = g.pinned && !g.clone;
  let to = home;
  if (home && !modes.space && !stay) {
    const { nodes } = getState().doc!;
    const hit = containerAt(pointer.x, pointer.y, { skip: g.skip, size: g.box, home: g.pinned ? null : home.id }, { sections: g.items.some((i) => nodes[i.id]?.isSection) });
    const outer = hit && chainOf(getState().doc!, home.id).some((n) => n.parentId === hit.id);
    // A layer in a layout only trades places while it stays inside its frame: its neighbours would take it in otherwise.
    const within = isFlow(home.node) && !g.items.some((i) => i.placed) && hit && hit.id !== home.id && chainOf(getState().doc!, hit.id).some((n) => n.id === home.id);
    if (hit && !within && !(outer && !g.fromInside && !g.pinned)) to = hit;
  }
  const away = !!to && to.id !== home?.id;
  g.to = away ? to : null;
  const flows = !!to && !stay && isFlow(to.node) && (away || !g.items.some((i) => i.placed));

  let snap = NO_SNAP;
  if (flows) {
    const slot = slotIn(to!.node, g.clone ? new Set() : g.skip, clientToWorld(pointer.x, pointer.y));
    g.slot = slot.index;
    setGesture({ dropLine: slot.line });
  } else {
    g.slot = null;
    if (snaps(e) && g.items.some((i) => i.placed || away)) {
      const near = to ?? pageRoot();
      const key = `${near?.id}${g.clone}`;
      let targets = g.targets.get(key);
      if (!targets && near) g.targets.set(key, (targets = snapTargets(near.node, g.clone ? new Set() : g.skip)));
      if (targets) {
        const axes = e.shiftKey ? { x: dx !== 0, y: dy !== 0 } : { x: true, y: true };
        const by = snapMove(moveBox(g.box, dx, dy), targets, reach(), axes);
        dx += by.dx;
        dy += by.dy;
        snap = snapView(moveBox(g.box, Math.round(dx), Math.round(dy)), targets, axes);
      }
    }
  }
  // Whole pixels, so what is shown while dragging is exactly where it lands.
  g.dx = Math.round(dx);
  g.dy = Math.round(dy);
  setGesture({ snap, dropTarget: away && to!.node.component !== 'PageRoot' ? to!.id : null, ...(flows ? {} : { dropLine: null }) });

  const ids = g.items.map((i) => i.id);
  const { transient } = getState();
  if (g.clone || away) {
    // Hidden where they are (their frame may clip them), shown under the pointer.
    const hidden = !g.clone;
    if (hidden !== (transient[ids[0]!]?.visibility === 'hidden') || (!hidden && Object.keys(transient).length)) {
      setState({ transient: hidden ? Object.fromEntries(ids.map((id) => [id, { visibility: 'hidden' }])) : {} });
    }
    setToolView({ clone: { ids, dx: g.dx, dy: g.dy, flow: flows, move: hidden } });
    return;
  }
  if (toolView.clone) setToolView({ clone: null });
  setState({
    transient: Object.fromEntries(
      g.items.map((i): [string, Record<string, string>] => [
        i.id,
        i.placed
          ? { left: px(i.left + g.dx), top: px(i.top + g.dy), right: 'auto', bottom: 'auto' }
          : { transform: `translate(${g.dx}px, ${g.dy}px)`, opacity: '0.85', pointerEvents: 'none' },
      ])
    ),
  });
}

/** A modifier went down/up mid-gesture: redraw it as if the pointer moved. */
export function refreshGesture(mods: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
  if (!gesture || !lastPointer) return;
  switch (gesture.kind) {
    case 'move':
    case 'draw':
    case 'line':
    case 'vector':
      break;
    case 'resize':
      if (!gesture.result) return;
      break;
    case 'radius':
      if (!gesture.to) return;
      break;
    case 'rotate':
      if (!gesture.turn) return;
      break;
    default:
      return;
  }
  onPointerMove({ clientX: lastPointer.clientX, clientY: lastPointer.clientY, shiftKey: mods.shiftKey, altKey: mods.altKey, ctrlKey: mods.ctrlKey, metaKey: mods.metaKey });
}

export function onPointerUp(e: PointerEvent) {
  const g = gesture;
  gesture = null;
  if (!g) return;
  setGesture({ snap: NO_SNAP, label: null, dropTarget: null });
  const s = getState();
  switch (g.kind) {
    case 'pan':
      setModes({ panning: false });
      return;
    case 'zoom':
      finishZoom(g, e);
      return;
    case 'press':
      // Plain click on an already-selected node (no drag): narrow selection to it.
      if (g.targetId && g.wasSelected && !g.shift && s.selection.length > 1) setState({ selection: [g.targetId] });
      else if (g.targetId && g.wasSelected && g.shift) setState({ selection: s.selection.filter((id) => id !== g.targetId) });
      else if (g.section && !g.deep) setState({ selection: [...g.additive.filter((id) => id !== g.section), g.section] });
      return;
    case 'move':
      void (g.clone ? commitClone(g) : commitMove(g));
      return;
    case 'marquee':
      setGesture({ marquee: null });
      return;
    case 'draw':
      setGesture({ draw: null });
      setState({ tool: 'select' });
      void commitDraw(g);
      return;
    case 'line':
      setGesture({ line: null });
      setState({ tool: 'select' });
      void commitLine(g);
      return;
    case 'pen':
      penUp();
      return;
    case 'vector':
      vectorUp();
      return;
    case 'pencil':
      setGesture({ pencil: null });
      void commitPencil(g);
      return;
    case 'resize':
      commitResize(g);
      return;
    case 'rotate':
      commitRotate(g);
      return;
    case 'radius':
      commitRadius(g);
      return;
  }
}

export function onDoubleClick(e: MouseEvent) {
  const s = getState();
  if (penActive()) return void finishPen();
  if (vectorActive()) return vectorDoubleClick(e);
  if (!s.doc || !picksLayers(s.tool) || modes.zoom) return;
  const target = drillTarget(e.clientX, e.clientY);
  if (!target) return;
  const node = s.doc.nodes[target];
  const editText = node?.component === 'Text' && !isReadOnly();
  if (editText && s.selection[0] === target) {
    setState({ editingTextId: target });
    return;
  }
  // The layer selected already: into its points. A drawing inside a frame is only picked at first.
  if (node?.component === 'SVG' && s.selection.length === 1 && s.selection[0] === target && startVector(target)) return;
  setState({ selection: [target] });
  if (editText) setState({ editingTextId: target });
}

export function onWheel(e: WheelEvent) {
  e.preventDefault();
  const cam = camera();
  if (e.ctrlKey || e.metaKey) {
    const vr = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025) * (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50 ? 4 : 1));
    zoomAt(cam.zoom * factor, e.clientX - vr.left, e.clientY - vr.top);
  } else {
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    setCamera({ ...cam, x: cam.x - dx, y: cam.y - dy });
  }
}

export function zoomAt(zoom: number, sx: number, sy: number) {
  const cam = camera();
  const z = Math.min(256, Math.max(0.02, zoom));
  const wx = (sx - cam.x) / cam.zoom;
  const wy = (sy - cam.y) / cam.zoom;
  setCamera({ zoom: z, x: sx - wx * z, y: sy - wy * z });
}

/** Center a world rect in the viewport at the zoom that fits it. */
export function fitRect(rect: Rect, padding = 80, maxZoom = 4) {
  setCamera(fitCamera(rect, viewportRect(), padding, maxZoom));
}

let zoomEndPending = false;

/** Z released: leave the zoom tool, or right after the zoom drag in progress ends. */
export function endZoomMode() {
  if (gesture?.kind === 'zoom') zoomEndPending = true;
  else setModes({ zoom: false });
}

function finishZoom(g: Extract<Gesture, { kind: 'zoom' }>, e: PointerEvent) {
  setToolView({ zoomRect: null });
  const vr = viewportRect();
  const cam = camera();
  const out = e.altKey;
  if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < DRAG_THRESHOLD) {
    zoomAt(out ? cam.zoom / 2 : cam.zoom * 2, e.clientX - vr.left, e.clientY - vr.top);
  } else if (out) {
    zoomAt(cam.zoom / 2, (g.startX + e.clientX) / 2 - vr.left, (g.startY + e.clientY) / 2 - vr.top);
  } else {
    fitRect(normRect(clientToWorld(g.startX, g.startY), clientToWorld(e.clientX, e.clientY)), 0, 256);
  }
  if (zoomEndPending) {
    zoomEndPending = false;
    setModes({ zoom: false });
  }
}

let keyPanFrame = 0;

/** Pan with the arrow keys for as long as `direction()` returns a heading (Shift = faster). */
export function startKeyPan(direction: () => { x: number; y: number; fast: boolean } | null) {
  if (keyPanFrame) return;
  let last = performance.now();
  const tick = (now: number) => {
    const d = direction();
    if (!d) {
      keyPanFrame = 0;
      return;
    }
    const len = Math.hypot(d.x, d.y);
    // Screen px per second, independent of the display's frame rate.
    const step = ((d.fast ? 2700 : 900) * Math.min(50, Math.max(0, now - last))) / 1000;
    last = now;
    if (len && step) {
      const cam = camera();
      setCamera({ ...cam, x: cam.x + (d.x / len) * step, y: cam.y + (d.y / len) * step });
    }
    keyPanFrame = requestAnimationFrame(tick);
  };
  const first = direction();
  if (first && (first.x || first.y)) {
    // A tap moves a little right away.
    const len = Math.hypot(first.x, first.y);
    const cam = camera();
    const step = first.fast ? 48 : 16;
    setCamera({ ...cam, x: cam.x + (first.x / len) * step, y: cam.y + (first.y / len) * step });
  }
  keyPanFrame = requestAnimationFrame(tick);
}

export function cancelGesture() {
  if (!gesture) return;
  if (gesture.kind === 'pan') setModes({ panning: false });
  gesture = null;
  zoomEndPending = false;
  penUp();
  vectorCancel();
  setGesture(NO_GESTURE);
  setToolView({ zoomRect: null, clone: null });
  setState({ transient: {} });
}

/** Window lost focus: keys may have been released elsewhere. */
export function resetModes() {
  if (gesture?.kind === 'zoom') {
    gesture = null;
    setToolView({ zoomRect: null });
  }
  zoomEndPending = false;
  spaceHeld = false;
  setModes({ space: false, zoom: false, alt: false });
}

// ---------------------------------------------------------------------------

function normRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

function scopeParentFor(clientX: number, clientY: number): string | null {
  const s = getState();
  const doc = s.doc!;
  const hit = hitStack(clientX, clientY).find((id) => doc.nodes[id]);
  if (!hit) return null;
  if (doc.nodes[hit]!.isSection) return hit;
  const artboard = chainOf(doc, hit).findLast((n) => !n.isSection);
  return artboard && artboard.children.length ? artboard.id : null;
}

function startMove(press: Extract<Gesture, { kind: 'press' }>) {
  const s = getState();
  const doc = s.doc!;
  const nodes = s.selection.map((id) => doc.nodes[id]).filter((n): n is NodeRecord => !!n && !n.isLocked);
  let items = nodes.flatMap((n): MoveItem[] => {
    const box = layoutBox(n.id);
    return box ? [{ id: n.id, left: box.x, top: box.y, placed: isPlaced(n) }] : [];
  });
  let home = commonParent(nodes);
  // Layers in a layout go together only when they share it; next to placed ones they stay.
  const flow = items.filter((i) => !i.placed);
  if (flow.length && (flow.length < items.length || !home)) {
    items = flow.length < items.length ? items.filter((i) => i.placed) : flow.filter((i) => i.id === press.targetId);
    home = commonParent(items.map((i) => doc.nodes[i.id]!));
  }
  if (home) items.sort((a, b) => home!.node.children.indexOf(a.id) - home!.node.children.indexOf(b.id));
  const box = unionRects(items.map((i) => worldRectOf(i.id)).filter((r): r is Rect => !!r));
  if (!items.length || !box) {
    gesture = null;
    return;
  }
  gesture = {
    kind: 'move',
    startX: press.startX,
    startY: press.startY,
    items,
    skip: new Set(items.map((i) => i.id)),
    home,
    pinned: items.some((i) => isInInstance(readerOf(doc), doc.nodes[i.id]!)),
    fromInside: !home || home.node.component === 'PageRoot' || hitStack(press.startX, press.startY).includes(home.id),
    box,
    to: null,
    slot: null,
    clone: false,
    dx: 0,
    dy: 0,
    targets: new Map(),
  };
}

async function commitMove(g: Move) {
  setGesture({ dropLine: null });
  const nodes = getState().doc?.nodes;
  const ids = g.items.map((i) => i.id);
  try {
    if (!nodes) return;
    if (g.to) {
      const to = nodes[g.to.id];
      if (!to) return;
      const styles = new Map(ids.map((id) => [id, dropStyles(nodes[id]!, to, { x: g.dx, y: g.dy })]));
      const moves = blockMoves(to.children, ids, to.id, g.slot ?? to.children.length).map((m) => ({ ...m, styles: styles.get(m.nodeId) }));
      await command({ type: 'move', moves });
      await rendered(ids);
      return;
    }
    if (g.slot !== null) {
      const parent = nodes[g.home!.id];
      const moves = parent ? blockMoves(parent.children, ids, parent.id, g.slot) : [];
      if (moves.length) await command({ type: 'move', moves });
      return;
    }
    const placed = g.items.filter((i) => i.placed);
    if (g.pinned && !placed.length) notify('component', 'Its component decides where this goes', 2000);
    if (placed.length && (g.dx || g.dy)) {
      await command({
        type: 'updateStyles',
        updates: placed.map((i) => ({
          nodeIds: [i.id],
          styles: { left: px(i.left + g.dx), top: px(i.top + g.dy), right: null, bottom: null } as StyleInput,
        })),
      });
    }
  } finally {
    setToolView({ clone: null });
    setState({ transient: {} });
  }
}

/** Resolves once the given nodes are in the DOM (or after a short timeout). */
function rendered(ids: string[]): Promise<void> {
  return new Promise((resolve) => {
    let frames = 0;
    const check = () => (ids.every((id) => elementFor(id)) || ++frames > 30 ? resolve() : requestAnimationFrame(check));
    check();
  });
}

/** Alt-drop: one duplicate command places every copy where it was dropped (a single undo step). */
async function commitClone(g: Move) {
  setGesture({ dropLine: null });
  const nodes = getState().doc?.nodes;
  const ids = g.items.map((i) => i.id);
  const to = g.to ? nodes?.[g.to.id] : undefined;
  const copies: Record<string, { parentId?: string; index?: number; styles?: StyleInput }> = {};
  g.items.forEach((i, k) => {
    const at = g.slot === null ? {} : { index: g.slot + k };
    if (to) copies[i.id] = { parentId: to.id, ...at, styles: dropStyles(nodes![i.id]!, to, { x: g.dx, y: g.dy }) };
    else if (i.placed) copies[i.id] = { styles: { left: px(i.left + g.dx), top: px(i.top + g.dy), right: null, bottom: null } };
    else copies[i.id] = at;
  });
  try {
    const result = await command<{ ids: string[] }>({ type: 'duplicate', nodeIds: ids, place: copies });
    const made = result.ids ?? [];
    await rendered(made);
    if (made.length) {
      rememberCopies(ids, made);
      setState({ selection: made });
    }
  } finally {
    setToolView({ clone: null });
  }
}

const DEFAULT_SIZE: Record<string, { w: number; h: number }> = {
  frame: { w: 400, h: 300 },
  section: { w: 800, h: 600 },
  rectangle: { w: 100, h: 100 },
  ellipse: { w: 100, h: 100 },
  polygon: { w: 100, h: 87 },
  star: { w: 100, h: 95 },
  text: { w: 0, h: 0 },
};

/** Inner points of a five-pointed star, as Figma draws it. */
const STAR_INSET = 0.382;

/** The tool went back to Move when the pointer was released: by the time the server answers, the next one may be picked. */
async function commitDraw(g: Extract<Gesture, { kind: 'draw' }>) {
  let rect = g.rect ?? { x: g.start.x, y: g.start.y, width: 0, height: 0 };
  const clicked = rect.width < 3 && rect.height < 3;
  const def = DEFAULT_SIZE[g.tool]!;
  if (clicked) rect = { x: g.start.x, y: g.start.y, width: def.w, height: def.h };

  const container = g.container.node;
  const isRoot = isCanvas(container);
  if (g.tool === 'section') return void (await drawSection(g.container, rect));
  if (g.tool === 'polygon' || g.tool === 'star') {
    const box = { x: rect.x, y: rect.y, width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
    const svg = g.tool === 'star' ? polygonSvg(box.width, box.height, 5, STAR_INSET) : polygonSvg(box.width, box.height, 3);
    await placeDrawing(g.container, { svg, box }, g.tool === 'star' ? 'Star' : 'Polygon');
    return;
  }
  const freeform = isRoot || container.styles.display === FREEFORM_DISPLAY;
  const origin = containerOrigin(container);
  const local = { x: rect.x - origin.x, y: rect.y - origin.y };
  const pos: Record<string, string> = freeform ? { left: px(local.x), top: px(local.y) } : {};

  let node: NewNode;
  switch (g.tool) {
    case 'frame':
      node = {
        component: 'Frame',
        label: isRoot ? 'Artboard' : 'Frame',
        styles: {
          ...pos,
          width: px(rect.width),
          height: px(rect.height),
          display: FREEFORM_DISPLAY,
          overflow: 'clip',
          ...(isRoot ? { backgroundColor: '#FFFFFF' } : {}),
        },
      };
      break;
    case 'rectangle':
      node = { component: 'Rectangle', label: 'Rectangle', styles: { ...pos, width: px(rect.width), height: px(rect.height), backgroundColor: '#D9D9D9' } };
      break;
    case 'ellipse':
      node = {
        component: 'Rectangle',
        label: 'Ellipse',
        styles: { ...pos, width: px(rect.width), height: px(rect.height), backgroundColor: '#D9D9D9', borderRadius: '50%' },
      };
      break;
    default:
      node = {
        component: 'Text',
        textValue: '',
        label: 'Text',
        styles: {
          ...pos,
          fontFamily: 'system-ui, sans-serif',
          fontSize: '16px',
          lineHeight: '24px',
          color: '#000000',
          ...(clicked ? {} : { width: px(rect.width) }),
        },
      };
  }
  const result = await command<{ ids: string[] }>({ type: 'createNodes', parentId: g.container.id, nodes: [node] });
  const id = result.ids[0];
  if (!id) return;
  // What is typed after placing text belongs in it, whatever a first letter picked meanwhile.
  setState(g.tool === 'text' ? { selection: [id], tool: 'select', editingTextId: id } : { selection: [id], editingTextId: null });
}

/** A section takes in what stands completely inside it. */
async function drawSection(container: Container, rect: Rect) {
  const doc = getState().doc;
  const inside = (doc?.nodes[container.id]?.children ?? []).filter((id) => {
    const r = worldRectOf(id);
    return r && !doc!.nodes[id]!.isLocked && rectContains(rect, r);
  });
  const origin = containerOrigin(container.node);
  const { ids } = await command<{ ids: string[] }>({
    type: 'section',
    parentId: container.id,
    nodeIds: inside,
    rect: { x: Math.round(rect.x - origin.x), y: Math.round(rect.y - origin.y), width: Math.round(rect.width), height: Math.round(rect.height) },
  });
  if (ids[0]) setState({ selection: ids, editingTextId: null });
}

async function commitLine(g: Extract<Gesture, { kind: 'line' }>) {
  const clicked = Math.hypot(g.to.x - g.from.x, g.to.y - g.from.y) * camera().zoom < DRAG_THRESHOLD;
  const to = clicked ? { x: g.from.x + 100, y: g.from.y } : g.to;
  await placeDrawing(g.container, lineDrawing(g.from, to, { arrow: g.arrow }), g.arrow ? 'Arrow' : 'Line');
}

/** Smooth a polyline into an SVG path using quadratic curves through midpoints. */
function smoothPath(points: Point[]): string {
  if (points.length < 2) {
    const p = points[0]!;
    return `M${p.x} ${p.y}l0.01 0`;
  }
  const f = (n: number) => Math.round(n * 100) / 100;
  let d = `M${f(points[0]!.x)} ${f(points[0]!.y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const next = points[i + 1]!;
    d += ` Q${f(p.x)} ${f(p.y)} ${f((p.x + next.x) / 2)} ${f((p.y + next.y) / 2)}`;
  }
  const last = points[points.length - 1]!;
  d += ` L${f(last.x)} ${f(last.y)}`;
  return d;
}

export const pencilStyle = { color: '#111111', width: 3 };

async function commitPencil(g: Extract<Gesture, { kind: 'pencil' }>) {
  const pts = g.points;
  if (!pts.length) return;
  const sw = pencilStyle.width;
  const bounds = unionRects(pts.map((p) => ({ x: p.x, y: p.y, width: 0, height: 0 })))!;
  const pad = sw;
  const x0 = bounds.x - pad;
  const y0 = bounds.y - pad;
  const w = Math.max(1, bounds.width + pad * 2);
  const h = Math.max(1, bounds.height + pad * 2);
  const d = smoothPath(pts.map((p) => ({ x: p.x - x0, y: p.y - y0 })));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="0 0 ${Math.round(w * 100) / 100} ${Math.round(h * 100) / 100}" fill="none">` +
    `<path d="${d}" stroke="${pencilStyle.color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  await placeDrawing(g.container, { svg, box: { x: x0, y: y0, width: w, height: h } }, 'Drawing');
}
