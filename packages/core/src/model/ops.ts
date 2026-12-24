import { normalizeStyleValue, type StyleMap } from '../styles/css.ts';
import { isAncestorOf, subtreeOf } from './tree.ts';
import { isCanvas } from './layout.ts';
import { OpError } from './errors.ts';
import { assertNoNesting, assertOwnLayers, linkForCopy } from './components.ts';
import type { Transaction } from './transaction.ts';
import { shaderDef } from '../shaders/registry.ts';
import { applyShaderPropsPatch } from '../shaders/props.ts';
import type { ShaderProps } from '../shaders/registry.ts';
import { cloneLists } from './text-lists.ts';
import { cloneRuns } from './text-runs.ts';
import type { ComponentType, NodeRecord } from './types.ts';

export { OpError };

export const CONTAINER_COMPONENTS: ReadonlySet<ComponentType> = new Set(['PageRoot', 'Frame']);

export function canHaveChildren(node: NodeRecord | undefined): boolean {
  return !!node && CONTAINER_COMPONENTS.has(node.component);
}

/** Input shape for creating nodes (nested). */
export interface NewNode {
  component: Exclude<ComponentType, 'PageRoot'>;
  label?: string;
  styles?: StyleMap;
  textValue?: string;
  src?: string;
  svg?: string;
  /** Embed layers: the HTML document to run. */
  html?: string;
  attrs?: Record<string, string>;
  props?: ShaderProps;
  isVisible?: boolean;
  isLocked?: boolean;
  /** Frames on the canvas: make it a section. */
  isSection?: true;
  children?: NewNode[];
}

export function defaultLabel(n: Pick<NewNode, 'component' | 'textValue'>): string {
  switch (n.component) {
    case 'Text': {
      const t = (n.textValue ?? '').replace(/\s+/g, ' ').trim();
      return t ? t.slice(0, 50) : 'Text';
    }
    case 'Image':
      return 'Image';
    case 'SVG':
      return 'SVG';
    case 'Video':
      return 'Video';
    case 'Lottie':
      return 'Lottie';
    case 'Embed':
      return 'Embed';
    default:
      return shaderDef(n.component)?.label ?? 'Frame';
  }
}

function clampIndex(index: number | undefined, length: number): number {
  if (index === undefined || index < 0 || index > length) return length;
  return Math.floor(index);
}

/** Create a (nested) subtree under `parentId` at `index` (append when omitted). Returns the root. */
export function createSubtree(tx: Transaction, parentId: string, input: NewNode, index?: number): NodeRecord {
  const parent = tx.getNode(parentId);
  if (!parent) throw new OpError(`Node not found: "${parentId}"`);
  if (!canHaveChildren(parent)) {
    throw new OpError(`Node "${parentId}" is a ${parent.component} and cannot have children.`);
  }
  assertOwnLayers(tx, parent);
  const root = buildRecords(tx, input, parentId);
  tx.updateNode(parentId, (p) => {
    p.children.splice(clampIndex(index, p.children.length), 0, root.id);
  });
  return root;
}

function buildRecords(tx: Transaction, input: NewNode, parentId: string): NodeRecord {
  const id = tx.nextNodeId();
  const record: NodeRecord = {
    id,
    component: input.component,
    label: (input.label?.trim() || defaultLabel(input)).slice(0, 500),
    parentId,
    children: [],
    styles: { ...(input.styles ?? {}) },
    isVisible: input.isVisible ?? true,
    isLocked: input.isLocked ?? false,
  };
  if (input.textValue !== undefined) record.textValue = input.textValue;
  if (input.src !== undefined) record.src = input.src;
  if (input.svg !== undefined) record.svg = input.svg;
  if (input.html !== undefined) record.html = input.html;
  if (input.attrs && Object.keys(input.attrs).length) record.attrs = { ...input.attrs };
  if (input.isSection && isCanvas(tx.getNode(parentId))) record.isSection = true;
  const shader = shaderDef(input.component);
  if (shader) {
    try {
      record.props = applyShaderPropsPatch(shader, {}, input.props ?? {});
    } catch (error) {
      throw new OpError(error instanceof Error ? error.message : String(error));
    }
  }
  tx.putNode(record);
  if (input.children?.length) {
    if (!CONTAINER_COMPONENTS.has(input.component)) {
      throw new OpError(`A ${input.component} node cannot have children.`);
    }
    for (const child of input.children) {
      const c = buildRecords(tx, child, id);
      record.children.push(c.id);
    }
    tx.putNode(record);
  }
  return record;
}

/** Remove a node and all its descendants. Returns removed ids (root first). */
export function deleteSubtree(tx: Transaction, id: string): string[] {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: "${id}"`);
  if (node.component === 'PageRoot') throw new OpError('Page roots cannot be deleted.');
  if (node.parentId) assertOwnLayers(tx, tx.getNode(node.parentId));
  const removed = subtreeOf(tx, id).map((n) => n.id);
  if (node.parentId) {
    tx.updateNode(node.parentId, (p) => {
      p.children = p.children.filter((c) => c !== id);
    });
  }
  for (const rid of removed) tx.removeNodeRecord(rid);
  return removed;
}

/** Move a node to a new parent/index, preserving its id. */
export function moveNode(tx: Transaction, id: string, newParentId: string, index?: number): void {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: "${id}"`);
  if (node.component === 'PageRoot') throw new OpError('Page roots cannot be moved.');
  const parent = tx.getNode(newParentId);
  if (!parent) throw new OpError(`Parent node not found: "${newParentId}"`);
  if (!canHaveChildren(parent)) {
    throw new OpError(`Node "${newParentId}" is a ${parent.component} and cannot have children.`);
  }
  if (newParentId === id || isAncestorOf(tx, id, newParentId)) {
    throw new OpError(`Cannot move "${id}" into itself or one of its descendants.`);
  }
  assertOwnLayers(tx, parent);
  if (node.parentId) assertOwnLayers(tx, tx.getNode(node.parentId));
  assertNoNesting(tx, id, parent);
  const oldParentId = node.parentId;
  if (oldParentId) {
    tx.updateNode(oldParentId, (p) => {
      p.children = p.children.filter((c) => c !== id);
    });
  }
  tx.updateNode(newParentId, (p) => {
    p.children.splice(clampIndex(index, p.children.length), 0, id);
  });
  tx.updateNode(id, (n) => {
    n.parentId = newParentId;
    // Off the canvas a section is an ordinary frame.
    if (n.isSection && !isCanvas(parent)) delete n.isSection;
  });
}

/**
 * Deep-clone a node under `newParentId` (default: same parent, right after the source). A copy of a component is
 * an instance of it; a copy of an instance is another one, with the same changes.
 */
export function duplicateSubtree(
  tx: Transaction,
  id: string,
  newParentId?: string,
  index?: number
): { rootId: string; idMap: Record<string, string> } {
  const source = tx.getNode(id);
  if (!source) throw new OpError(`Node not found: "${id}"`);
  if (source.component === 'PageRoot') throw new OpError('Page roots cannot be duplicated.');
  const parentId = newParentId ?? source.parentId!;
  const parent = tx.getNode(parentId);
  if (!parent) throw new OpError(`Parent node not found: "${parentId}"`);
  if (!canHaveChildren(parent)) {
    throw new OpError(`Node "${parentId}" is a ${parent.component} and cannot have children.`);
  }
  if (isAncestorOf(tx, id, parentId) || parentId === id) {
    throw new OpError(`Cannot duplicate "${id}" into itself or one of its descendants.`);
  }
  assertOwnLayers(tx, parent);
  const idMap: Record<string, string> = {};
  const cloneRec = (srcId: string, newParent: string, inComponent: boolean): string => {
    const src = tx.getNode(srcId)!;
    const linked = inComponent || !!src.isComponent;
    const newId = tx.nextNodeId();
    idMap[srcId] = newId;
    const copy: NodeRecord = {
      ...src,
      id: newId,
      parentId: newParent,
      children: [],
      styles: { ...src.styles },
      ...(src.attrs ? { attrs: { ...src.attrs } } : {}),
      ...(src.textRuns ? { textRuns: cloneRuns(src.textRuns) } : {}),
      ...(src.textLists ? { textLists: cloneLists(src.textLists) } : {}),
      ...(src.props ? { props: structuredClone(src.props) } : {}),
      ...(src.layoutGuides ? { layoutGuides: structuredClone(src.layoutGuides) } : {}),
    };
    if (copy.isSection && !isCanvas(tx.getNode(newParent))) delete copy.isSection;
    const link = linkForCopy(src, linked);
    if (link) copy.instance = link;
    delete copy.isComponent;
    delete copy.imageGeneration;
    if (src.imageGeneration?.status === 'ready') copy.imageGeneration = { ...src.imageGeneration };
    tx.putNode(copy);
    copy.children = src.children.filter((c) => tx.getNode(c)).map((c) => cloneRec(c, newId, linked));
    tx.putNode(copy);
    return newId;
  };
  const rootId = cloneRec(id, parentId, false);
  const insertAt = index ?? (parentId === source.parentId ? parent.children.indexOf(id) + 1 : undefined);
  tx.updateNode(parentId, (p) => {
    p.children.splice(clampIndex(insertAt, p.children.length), 0, rootId);
  });
  return { rootId, idMap };
}

/**
 * Merge styles into a node. `null`, `undefined` or `""` remove a property.
 * Numbers get `px` where CSS expects a length.
 */
export function patchStyles(tx: Transaction, id: string, styles: Record<string, unknown>): NodeRecord {
  const node = tx.updateNode(id, (n) => {
    for (const [prop, raw] of Object.entries(styles)) {
      const value = normalizeStyleValue(prop, raw);
      if (value === null) delete n.styles[prop];
      else n.styles[prop] = value;
    }
  });
  if (!node) throw new OpError(`Node not found: "${id}"`);
  return node;
}
