import { pxValue } from '../styles/css.ts';
import type { NodeRecord } from './types.ts';

/**
 * How layers are laid out. A layer sits on the infinite canvas (its parent is a PageRoot or a section), in a freeform frame
 * (children placed by left/top), or in normal flow. Rendering, export, editing and the editor all read these
 * rules from here.
 */

/** Sentinel display value for "freeform" containers (children positioned absolutely). */
export const FREEFORM_DISPLAY = '*';

/** The infinite canvas (a page), or a section of it: what is placed on it are artboards and sections, not parts of a design. */
export function isCanvas(node: NodeRecord | undefined): boolean {
  return !!node && (node.component === 'PageRoot' || !!node.isSection);
}

export function isFreeform(node: NodeRecord): boolean {
  return node.component === 'PageRoot' || node.styles.display === FREEFORM_DISPLAY;
}

/** How a node's parent lays it out: the canvas (a page or a section), freeform frame, normal flow, or none. */
export type ParentKind = 'root' | 'freeform' | 'flow' | 'none';

export function parentKindOf(parent: NodeRecord | undefined): ParentKind {
  if (!parent) return 'none';
  if (isCanvas(parent)) return 'root';
  return isFreeform(parent) ? 'freeform' : 'flow';
}

/** Placed by left/top (on the canvas, in a freeform frame, or absolutely) rather than by its parent's layout. */
export function isPositioned(node: NodeRecord, parent: NodeRecord | undefined): boolean {
  const kind = parentKindOf(parent);
  return kind === 'root' || kind === 'freeform' || node.styles.position === 'absolute' || node.styles.position === 'fixed';
}

/** A display value whose container lays out its children itself (flex or grid, inline variants included). */
export function laysOutChildren(display: string | undefined): boolean {
  return !!display && /flex|grid/.test(display);
}

/** A positioned layer's box from its styles; a missing left/top means 0 (where the canvas and freeform frames put it). */
export function positionedRect(node: NodeRecord): { left: number; top: number; width: number; height: number } {
  return {
    left: pxValue(node.styles.left) ?? 0,
    top: pxValue(node.styles.top) ?? 0,
    width: pxValue(node.styles.width) ?? 0,
    height: pxValue(node.styles.height) ?? 0,
  };
}
