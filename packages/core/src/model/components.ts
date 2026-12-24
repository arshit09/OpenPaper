import { displayName } from './labels.ts';
import { OpError } from './errors.ts';
import { cloneLists } from './text-lists.ts';
import { cloneRuns } from './text-runs.ts';
import { ancestorsOf, subtreeOf } from './tree.ts';
import type { DocReader, Transaction } from './transaction.ts';
import type { InstanceLink, NodeRecord } from './types.ts';

/**
 * Components and their instances.
 *
 * A component is a frame marked `isComponent`. An instance is a real copy of it in which every layer is linked to
 * the layer it was copied from (`instance.of`), so everything that reads a document (rendering, export, agents)
 * sees ordinary layers. After each transaction the instances are brought in line with what they come from:
 * whatever was edited on an instance itself stays as it is (`instance.changed`), the rest follows.
 *
 * Links go one level: a component that holds an instance of another one is copied with links to its own layers,
 * and those follow the other component in turn. Which layers an instance has is up to its component: they can be
 * restyled, reworded and hidden, but not added, moved or deleted.
 */

/** Parts of a layer that are its own or its component's as a whole. Style properties count one by one, as `styles.<property>`. */
const PARTS = {
  label: ['label', 'labelIsModified'],
  text: ['textValue', 'textRuns', 'textLists'],
  drawing: ['component', 'svg'],
  src: ['src'],
  html: ['html'],
  attrs: ['attrs'],
  props: ['props'],
  visible: ['isVisible'],
  layoutGuides: ['layoutGuides'],
} as const satisfies Record<string, ReadonlyArray<keyof NodeRecord>>;
type Part = keyof typeof PARTS;
const PART_NAMES = Object.keys(PARTS) as Part[];

/** Where an instance stands is up to what it stands in, not to its component. */
const PLACEMENT = new Set(
  (
    'position left top right bottom inset rotate translate margin marginTop marginRight marginBottom marginLeft marginBlock marginInline ' +
    'alignSelf justifySelf flex flexGrow flexShrink flexBasis order zIndex gridArea gridColumn gridColumnStart gridColumnEnd gridRow gridRowStart gridRowEnd'
  ).split(' ')
);

export const isPlacement = (property: string) => PLACEMENT.has(property);

/** A key an instance itself (not a layer in it) never takes from its component. */
const ofPlacement = (key: string) => key === 'visible' || (key.startsWith('styles.') && isPlacement(key.slice(7)));

// ---- reading --------------------------------------------------------------------------------------------

/** The component a layer is an instance of; null for every other layer, those inside an instance included. */
export function componentOf(reader: DocReader, node: NodeRecord | undefined): NodeRecord | null {
  let n = node;
  for (let guard = 0; n?.instance && guard < 100; guard++) {
    n = reader.getNode(n.instance.of);
    if (n?.isComponent) return n;
  }
  return null;
}

/** The outermost instance a layer is, or is part of. */
export function instanceAround(reader: DocReader, node: NodeRecord | undefined): NodeRecord | null {
  let n = node;
  while (n?.instance) {
    const parent = n.parentId ? reader.getNode(n.parentId) : undefined;
    if (!parent?.instance) return n;
    n = parent;
  }
  return null;
}

/** A layer whose place is fixed by a component: it is inside an instance. */
export function isInInstance(reader: DocReader, node: NodeRecord): boolean {
  return !!(node.parentId && reader.getNode(node.parentId)?.instance);
}

/** The file's components. */
export function componentsOf(reader: DocReader): NodeRecord[] {
  return [...reader.allNodes()].filter((n) => n.isComponent);
}

/** The instances of a component, those inside other instances left out. */
export function instancesOf(reader: DocReader, componentId: string): NodeRecord[] {
  return [...reader.allNodes()].filter((n) => n.instance?.of === componentId);
}

/** Refuse to add, move or delete layers where a component decides which there are. */
export function assertOwnLayers(reader: DocReader, parent: NodeRecord | undefined): void {
  if (!parent?.instance) return;
  const around = instanceAround(reader, parent)!;
  const main = componentOf(reader, around);
  throw new OpError(`"${displayName(around)}" is an instance${main ? ` of "${displayName(main)}"` : ''}: add, move and delete layers in the component, or detach the instance first`);
}

/** Refuse to put a component into another one (an instance of it can go there). */
export function assertNoNesting(reader: DocReader, id: string, parent: NodeRecord): void {
  const outer = [parent, ...ancestorsOf(reader, parent.id)].find((n) => n.isComponent);
  const inner = outer && subtreeOf(reader, id).find((n) => n.isComponent);
  if (inner) throw new OpError(`"${displayName(inner)}" is a component, which can't go into the component "${displayName(outer)}": put an instance of it there`);
}

// ---- links ----------------------------------------------------------------------------------------------

function linkTo(of: string, changed: Iterable<string> = []): InstanceLink {
  const own = [...new Set(changed)].sort();
  return own.length ? { of, changed: own } : { of };
}

/** The link a copy of `source` gets: to a component's own layers when it is (in) one, else the same as the source has. */
export function linkForCopy(source: NodeRecord, inComponent: boolean): InstanceLink | undefined {
  return inComponent ? { of: source.id } : source.instance && linkTo(source.instance.of, source.instance.changed);
}

/**
 * Follow the links of a layer and everything in it one step further: a plain layer loses its link, and an
 * instance that came with a component becomes an instance of its own.
 */
export function unlinkOnce(tx: Transaction, id: string): void {
  for (const n of subtreeOf(tx, id)) {
    if (!n.instance) continue;
    const from = (tx.getNode(n.instance.of) ?? tx.baseNode(n.instance.of))?.instance;
    const next = from && linkTo(from.of, [...(from.changed ?? []), ...(n.instance.changed ?? [])]);
    tx.updateNode(n.id, (d) => {
      if (next) d.instance = next;
      else delete d.instance;
    });
  }
}

/** Unlink instances whose component is gone. */
function settle(tx: Transaction, id: string): void {
  for (let guard = 0; guard < 100; guard++) {
    const n = tx.getNode(id);
    if (!n) return;
    if (!n.instance) {
      n.children.forEach((c) => settle(tx, c));
      return;
    }
    if (tx.getNode(n.instance.of)?.isComponent) return;
    unlinkOnce(tx, id);
  }
}

// ---- what is an instance's own --------------------------------------------------------------------------

const text = (v: unknown) => JSON.stringify(v) ?? '';

function samePart(a: NodeRecord, b: NodeRecord, part: Part): boolean {
  if (part === 'visible') return a.isVisible === b.isVisible;
  // The moment a shader is stopped at is no edit.
  if (part === 'props') return text({ ...a.props, frame: 0 }) === text({ ...b.props, frame: 0 });
  if (part === 'label') return a.label === b.label;
  return PARTS[part].every((field) => text(a[field]) === text(b[field]));
}

/** What two versions of a layer differ in, as keys of `InstanceLink.changed`. */
function differences(a: NodeRecord, b: NodeRecord): string[] {
  const out: string[] = PART_NAMES.filter((part) => !samePart(a, b, part));
  for (const k of new Set([...Object.keys(a.styles), ...Object.keys(b.styles)])) if (a.styles[k] !== b.styles[k]) out.push(`styles.${k}`);
  return out;
}

/** Remember what was edited on a layer of an instance. Edits back to what the component has are forgotten. */
function noteChanges(tx: Transaction, id: string): void {
  const now = tx.getNode(id);
  const before = tx.baseNode(id);
  // A layer that had another link got this one with everything it says.
  if (!now?.instance || (before && now.instance !== before.instance)) return;
  const source = tx.getNode(now.instance.of);
  if (!source) return;
  const own = new Set(now.instance.changed);
  const differing = differences(now, source);
  const apart = new Set(differing);
  let edited = false;
  // A new copy was the same as its source, but for what it says: whatever else differs was edited since.
  for (const key of before ? differences(before, now) : differing) {
    if (own.has(key) === apart.has(key) || (source.isComponent && ofPlacement(key))) continue;
    if (apart.has(key)) own.add(key);
    else own.delete(key);
    edited = true;
  }
  if (edited) tx.updateNode(id, (n) => (n.instance = linkTo(source.id, own)));
}

/** Copy `keys` of one layer onto another (undefined values are taken off). */
export function copyKeys(to: NodeRecord, from: NodeRecord, keys: Iterable<string>): void {
  const target = to as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (key.startsWith('styles.')) {
      const k = key.slice(7);
      if (from.styles[k] === undefined) delete to.styles[k];
      else to.styles[k] = from.styles[k];
    } else {
      for (const field of PARTS[key as Part] ?? []) {
        if (from[field] === undefined) delete target[field];
        else target[field] = structuredClone(from[field]);
      }
    }
  }
}

// ---- following ------------------------------------------------------------------------------------------

/** Make a layer of an instance look like its source, apart from what is its own. Returns whether that changed it. */
function inherit(tx: Transaction, id: string, source: NodeRecord): boolean {
  const n = tx.getNode(id)!;
  const own = new Set(n.instance!.changed);
  const keeps = (key: string) => own.has(key) || (!!source.isComponent && ofPlacement(key));
  // In the source's order, since a later property can override an earlier one.
  const styles: NodeRecord['styles'] = {};
  for (const [k, v] of Object.entries(source.styles)) {
    const value = keeps(`styles.${k}`) ? n.styles[k] : v;
    if (value !== undefined) styles[k] = value;
  }
  for (const [k, v] of Object.entries(n.styles)) if (v !== undefined && !(k in styles) && keeps(`styles.${k}`)) styles[k] = v;
  const next: NodeRecord = { ...n, styles };
  copyKeys(next, source, PART_NAMES.filter((part) => !keeps(part)));
  if (n.props?.frame !== undefined && next.props) next.props = { ...next.props, frame: n.props.frame };
  if (!differences(n, next).length && text(n.labelIsModified) === text(next.labelIsModified)) return false;
  tx.putNode(next);
  return true;
}

/** A linked copy of `source`, without what is in it. Its parent has to list it. */
function mirror(tx: Transaction, source: NodeRecord, parentId: string): string {
  const copy: NodeRecord = {
    ...source,
    id: tx.nextNodeId(),
    parentId,
    children: [],
    styles: { ...source.styles },
    ...(source.attrs ? { attrs: { ...source.attrs } } : {}),
    ...(source.textRuns ? { textRuns: cloneRuns(source.textRuns) } : {}),
    ...(source.textLists ? { textLists: cloneLists(source.textLists) } : {}),
    ...(source.props ? { props: structuredClone(source.props) } : {}),
    ...(source.layoutGuides ? { layoutGuides: structuredClone(source.layoutGuides) } : {}),
    instance: { of: source.id },
  };
  delete copy.isComponent;
  if (copy.imageGeneration?.status !== 'ready') delete copy.imageGeneration;
  tx.putNode(copy);
  return copy.id;
}

/** Bring an instance in line with its component: its looks, and which layers it has. Returns whether that changed it. */
export function followComponent(tx: Transaction, instanceId: string): boolean {
  let did = false;
  const linked = new Map<string, string>();
  const spare = new Set<string>();
  for (const n of subtreeOf(tx, instanceId)) {
    if (!n.instance) continue;
    if (linked.has(n.instance.of)) spare.add(n.id);
    else linked.set(n.instance.of, n.id);
  }
  const visit = (id: string, source: NodeRecord) => {
    did = inherit(tx, id, source) || did;
    const before = tx.getNode(id)!.children;
    const children = source.children.flatMap((childId) => {
      const child = tx.getNode(childId);
      if (!child) return [];
      // Found anywhere in the instance: a layer moved around in the component keeps what is its own.
      const at = linked.get(childId) ?? mirror(tx, child, id);
      linked.delete(childId);
      if (tx.getNode(at)!.parentId !== id) tx.updateNode(at, (n) => (n.parentId = id));
      visit(at, child);
      return [at];
    });
    // Layers that came in some other way (a merge of two versions, say) are not the component's to remove.
    children.push(...before.filter((c) => tx.getNode(c) && !tx.getNode(c)!.instance));
    if (children.length !== before.length || children.some((c, i) => c !== before[i])) {
      tx.updateNode(id, (n) => (n.children = children));
      did = true;
    }
  };
  const top = tx.getNode(instanceId)!;
  linked.delete(top.instance!.of);
  visit(instanceId, tx.getNode(top.instance!.of)!);
  // What the component no longer has.
  for (const id of [...linked.values(), ...spare]) {
    const n = tx.getNode(id);
    if (!n) continue;
    for (const c of n.children) if (tx.getNode(c) && !tx.getNode(c)!.instance) for (const gone of subtreeOf(tx, c)) tx.removeNodeRecord(gone.id);
    tx.removeNodeRecord(id);
    did = true;
  }
  return did;
}

/**
 * Bring every instance in line after an edit. `touched`: the layers it wrote. `detect`: what was edited on an
 * instance becomes its own (not for content that comes from elsewhere or from undo, which says so itself).
 */
export function syncComponents(tx: Transaction, touched: readonly string[], opts: { detect: boolean }): void {
  const linked = [...tx.allNodes()].filter((n) => n.instance);
  if (!linked.length || !touched.length) return;
  if (opts.detect) {
    for (const id of touched) noteChanges(tx, id);
  }
  const isTop = (n: NodeRecord) => !!n.instance && !(n.parentId && tx.getNode(n.parentId)?.instance);
  for (const { id } of linked) {
    const n = tx.getNode(id);
    if (n && isTop(n)) settle(tx, id);
  }

  // Which component's instances stand in which component: the ones inside follow first.
  const tops = [...tx.allNodes()].filter(isTop);
  const holderOf = new Map(tops.map((n) => [n.id, ancestorsOf(tx, n.id).find((a) => a.isComponent)?.id]));
  const byComponent = new Map<string, string[]>();
  for (const n of tops) byComponent.set(n.instance!.of, [...(byComponent.get(n.instance!.of) ?? []), n.id]);
  const order: string[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const visit = (componentId: string) => {
    if (state.get(componentId) === 'done') return;
    if (state.get(componentId) === 'open') throw new OpError(`"${displayName(tx.getNode(componentId)!)}" can't contain an instance of itself`);
    state.set(componentId, 'open');
    for (const n of tops) if (holderOf.get(n.id) === componentId) visit(n.instance!.of);
    state.set(componentId, 'done');
    order.push(componentId);
  };
  for (const id of byComponent.keys()) visit(id);

  // Only what an edit reached: a component with a changed layer, an instance with one.
  const dirty = new Set<string>();
  for (const id of touched) {
    for (let n = tx.getNode(id), guard = 0; n && guard < 10_000; guard++) {
      if (n.isComponent || isTop(n)) dirty.add(n.id);
      n = n.parentId ? tx.getNode(n.parentId) : undefined;
    }
  }
  for (const componentId of order) {
    for (const id of byComponent.get(componentId) ?? []) {
      if (!dirty.has(componentId) && !dirty.has(id)) continue;
      const holder = holderOf.get(id);
      if (followComponent(tx, id) && holder) dirty.add(holder);
    }
  }
}
