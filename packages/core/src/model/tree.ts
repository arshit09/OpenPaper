import { pageIdFromRootId } from './ids.ts';
import { isCanvas } from './layout.ts';
import type { DocReader } from './transaction.ts';
import type { NodeRecord, PaperDocument } from './types.ts';

/** Parent walks stop here, so a corrupt parent cycle can't hang a caller. */
const MAX_DEPTH = 10_000;

/** The first page in the page list that exists, or null. */
export function firstPageId(doc: Pick<PaperDocument, 'pageList' | 'pages'>): string | null {
  return doc.pageList.find((p) => p.type === 'page' && doc.pages[p.id])?.id ?? null;
}

/** The page holding a node: the page whose root is the node's PageRoot. */
export function pageIdOfNode(reader: DocReader, nodeId: string): string | null {
  const root = pageRootOfNode(reader, nodeId);
  if (!root) return null;
  const direct = pageIdFromRootId(root.id);
  if (direct && reader.getPage(direct)?.rootId === root.id) return direct;
  for (const item of reader.getPageList()) {
    if (item.type === 'page' && reader.getPage(item.id)?.rootId === root.id) return item.id;
  }
  return null;
}

/** The PageRoot ancestor (or the node itself when it is a PageRoot). */
export function pageRootOfNode(reader: DocReader, nodeId: string): NodeRecord | null {
  let node = reader.getNode(nodeId);
  let guard = 0;
  while (node && guard++ < MAX_DEPTH) {
    if (node.component === 'PageRoot') return node;
    if (!node.parentId) return null;
    node = reader.getNode(node.parentId);
  }
  return null;
}

/** The page root or section a node stands on or is a part of something on (the node itself when it is one). */
export function canvasOf(reader: DocReader, nodeId: string): NodeRecord | null {
  let node = reader.getNode(nodeId);
  let guard = 0;
  while (node && guard++ < MAX_DEPTH) {
    if (isCanvas(node)) return node;
    node = node.parentId ? reader.getNode(node.parentId) : undefined;
  }
  return null;
}

/** True when the node is a top-level frame on a page or in a section of it (an artboard). Sections themselves are not. */
export function isArtboard(reader: DocReader, node: NodeRecord | undefined): boolean {
  if (!node || !node.parentId || node.component === 'PageRoot' || node.isSection) return false;
  return isCanvas(reader.getNode(node.parentId));
}

/** The artboard containing the node (the node itself when it is an artboard). */
export function artboardOf(reader: DocReader, nodeId: string): NodeRecord | null {
  let node = reader.getNode(nodeId);
  let guard = 0;
  while (node && guard++ < MAX_DEPTH) {
    if (node.component === 'PageRoot') return null;
    if (isArtboard(reader, node)) return node;
    node = node.parentId ? reader.getNode(node.parentId) : undefined;
  }
  return null;
}

/** The artboard containing a node; null for artboards themselves and page-level items. */
export function artboardFrameOf(reader: DocReader, node: NodeRecord): NodeRecord | null {
  const parent = node.parentId ? reader.getNode(node.parentId) : undefined;
  if (!parent || isCanvas(parent)) return null;
  return artboardOf(reader, node.id);
}

/** What stands on a page's canvas, in layer order: its artboards and loose layers, those in sections included. */
export function canvasItems(reader: DocReader, canvas: NodeRecord): NodeRecord[] {
  return childrenOf(reader, canvas).flatMap((n) => (n.isSection ? canvasItems(reader, n) : [n]));
}

/** The sections on a page, outer ones before the ones in them. */
export function sectionsOf(reader: DocReader, canvas: NodeRecord): NodeRecord[] {
  return childrenOf(reader, canvas).flatMap((n) => (n.isSection ? [n, ...sectionsOf(reader, n)] : []));
}

/** Ancestors from parent up to (and including) the PageRoot. */
export function ancestorsOf(reader: DocReader, nodeId: string): NodeRecord[] {
  const out: NodeRecord[] = [];
  let node = reader.getNode(nodeId);
  let guard = 0;
  while (node?.parentId && guard++ < MAX_DEPTH) {
    const parent = reader.getNode(node.parentId);
    if (!parent) break;
    out.push(parent);
    node = parent;
  }
  return out;
}

/** True if `ancestorId` is a strict ancestor of `nodeId`. */
export function isAncestorOf(reader: DocReader, ancestorId: string, nodeId: string): boolean {
  return ancestorsOf(reader, nodeId).some((n) => n.id === ancestorId);
}

/** Locked itself or inside a locked layer. */
export function isLocked(reader: DocReader, node: NodeRecord): boolean {
  return !!node.isLocked || ancestorsOf(reader, node.id).some((n) => n.isLocked);
}

/** Children of a node in layer order (missing records skipped). */
export function childrenOf(reader: DocReader, node: NodeRecord): NodeRecord[] {
  return node.children.map((id) => reader.getNode(id)).filter((n): n is NodeRecord => !!n);
}

/** Breadth-first list of all descendants. */
export function descendantsBfs(reader: DocReader, node: NodeRecord): NodeRecord[] {
  // The output doubles as the queue: `shift()` and spreading wide child lists don't scale.
  const out = childrenOf(reader, node);
  for (let i = 0; i < out.length; i++) {
    for (const child of childrenOf(reader, out[i]!)) out.push(child);
  }
  return out;
}

/** Pre-order list of the subtree rooted at `rootId` (root included). */
export function subtreeOf(reader: DocReader, rootId: string): NodeRecord[] {
  const out: NodeRecord[] = [];
  const stack: string[] = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    const node = reader.getNode(id);
    if (!node) continue;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return out;
}

/** Text of a node's subtree, concatenated (used for reference prompts and search). */
export function subtreeText(reader: DocReader, rootId: string): string {
  return subtreeOf(reader, rootId)
    .filter((n) => n.component === 'Text' && n.textValue)
    .map((n) => n.textValue)
    .join(' ');
}
