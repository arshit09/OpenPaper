import { FREEFORM_DISPLAY, isCanvas, positionedRect } from '../model/layout.ts';
import { createSubtree, moveNode, OpError, patchStyles } from '../model/ops.ts';
import { displayName } from '../model/labels.ts';
import type { Transaction } from '../model/transaction.ts';
import type { LayoutMap, NodeRecord } from '../model/types.ts';
import { pxValue } from '../styles/css.ts';
import type { Bounds } from '../vector/path.ts';
import { boxOf, FALLBACK_SIZE, placer, SECTION_PADDING, type Placer } from './placement.ts';

/**
 * Sections: named areas of the canvas that keep artboards together. A section is a freeform frame marked
 * `isSection`; it stands on a page or in another section, and what is in it is placed the way things on the
 * canvas are.
 */

/** Size of a new, empty section nobody gave a size. */
export const SECTION_SIZE = { width: 800, height: 600 } as const;

/** A soft tint and a thin line that show on light and dark canvases. The line is an outline, so it moves nothing inside. */
const SECTION_STYLES = { display: FREEFORM_DISPLAY, borderRadius: '8px', backgroundColor: 'rgba(127, 127, 127, 0.12)', outline: '1px solid rgba(127, 127, 127, 0.4)' };

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/** A layer's box in its parent; `boxes` has the measured ones, for sizes the styles leave open. */
function boxIn(node: NodeRecord, boxes?: Record<string, Bounds>): Bounds {
  const known = boxes?.[node.id];
  if (known) return known;
  const r = positionedRect(node);
  return { x: r.left, y: r.top, width: r.width || FALLBACK_SIZE.width, height: r.height || FALLBACK_SIZE.height };
}

export interface SectionOptions {
  /** Where it goes, in the parent's coordinates (default: around `nodeIds`, else a free spot). */
  rect?: Bounds;
  /** What goes into it: layers standing on the same page or section. They stay where they are on the canvas. */
  nodeIds?: readonly string[];
  label?: string;
  boxes?: Record<string, Bounds>;
  /** Finds the free spot for an empty section without a `rect`. */
  placer?: Placer;
}

/** Add a section to a page (or to another section). Returns its id. */
export function createSection(tx: Transaction, parentId: string, opts: SectionOptions = {}): string {
  const parent = tx.getNode(parentId);
  if (!parent) throw new OpError(`Node not found: ${parentId}`);
  if (!isCanvas(parent)) throw new OpError(`"${displayName(parent)}" is part of a design: sections go on the canvas, around artboards`);
  const nodes = [...new Set(opts.nodeIds ?? [])].map((id) => {
    const node = tx.getNode(id);
    if (!node) throw new OpError(`Node not found: ${id}`);
    if (node.parentId !== parentId) throw new OpError(`"${displayName(node)}" is not on the same canvas: a section holds artboards and layers that stand side by side on the page`);
    return node;
  });
  nodes.sort((a, b) => parent.children.indexOf(a.id) - parent.children.indexOf(b.id));
  const held = nodes.map((n) => boxIn(n, opts.boxes));
  let rect = opts.rect;
  if (!rect && held.length) {
    const x = Math.min(...held.map((b) => b.x)) - SECTION_PADDING;
    const y = Math.min(...held.map((b) => b.y)) - SECTION_PADDING;
    rect = { x, y, width: Math.max(...held.map((b) => b.x + b.width)) + SECTION_PADDING - x, height: Math.max(...held.map((b) => b.y + b.height)) + SECTION_PADDING - y };
  }
  rect ??= { ...(opts.placer?.spot(SECTION_SIZE.width, SECTION_SIZE.height) ?? { x: 0, y: 0 }), ...SECTION_SIZE };
  if (!(rect.width > 0 && rect.height > 0)) throw new OpError('A section needs a width and a height');
  const section = createSubtree(
    tx,
    parentId,
    {
      component: 'Frame',
      isSection: true,
      label: opts.label?.trim() || nextName(tx),
      styles: { left: px(rect.x), top: px(rect.y), width: px(rect.width), height: px(rect.height), ...SECTION_STYLES },
    },
    // Where its lowest layer was; an empty one goes behind everything, so it never covers a design.
    nodes.length ? parent.children.indexOf(nodes[0]!.id) : 0
  );
  opts.placer?.placed(section.id);
  if (opts.label?.trim()) {
    tx.updateNode(section.id, (n) => {
      n.labelIsModified = true;
    });
  }
  nodes.forEach((node, i) => {
    moveNode(tx, node.id, section.id, i);
    const r = positionedRect(node);
    patchStyles(tx, node.id, { left: px(r.left - rect.x), top: px(r.top - rect.y) });
  });
  return section.id;
}

/** "Section 1", or the next number no section in the file has. */
function nextName(tx: Transaction): string {
  let n = 1;
  for (const node of tx.allNodes()) {
    const m = node.isSection ? /^Section (\d+)$/.exec(node.label) : null;
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return `Section ${n}`;
}

/** A layer just moved into a section from elsewhere: give it a free spot there unless it already stands inside. */
export function settleInSection(tx: Transaction, id: string, layout?: LayoutMap | null): void {
  const node = tx.getNode(id);
  const section = node?.parentId ? tx.getNode(node.parentId) : undefined;
  if (!node || !section?.isSection) return;
  const b = boxOf(tx, node, null);
  const m = layout?.[id];
  const width = m?.width ?? b.width;
  const height = m?.height ?? b.height;
  const room = positionedRect(section);
  if (node.styles.left !== undefined && b.x >= 0 && b.y >= 0 && b.x + width <= room.width && b.y + height <= room.height) return;
  const free = placer(tx, section.id);
  free.placed(id);
  const spot = free.spot(width, height);
  patchStyles(tx, id, { left: px(spot.x), top: px(spot.y) });
  growSection(tx, section.id, { [id]: { ...spot, width, height } });
}

/** Make a section big enough for what is in it, to the right and below; the sections around it follow. */
export function growSection(tx: Transaction, id: string, boxes?: Record<string, Bounds>): void {
  let section = tx.getNode(id);
  while (section?.isSection) {
    const held = section.children.map((c) => tx.getNode(c)).filter((n): n is NodeRecord => !!n).map((n) => boxIn(n, boxes));
    const width = Math.max(pxValue(section.styles.width) ?? 0, ...held.map((b) => b.x + b.width + SECTION_PADDING));
    const height = Math.max(pxValue(section.styles.height) ?? 0, ...held.map((b) => b.y + b.height + SECTION_PADDING));
    patchStyles(tx, section.id, { width: px(width), height: px(height) });
    section = section.parentId ? tx.getNode(section.parentId) : undefined;
  }
}
