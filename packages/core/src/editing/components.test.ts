import { describe, expect, it } from 'vitest';
import {
  basicInfo,
  componentOf,
  createDocument,
  duplicatePage,
  History,
  nodeInfo,
  nodesToHtml,
  readerOf,
  runCommand,
  subtreeOf,
  Transaction,
  treeSummary,
  type ActorInfo,
  type EditorCommand,
  type NewNode,
  type NodeRecord,
  type PaperDocument,
} from '../index.ts';

const text = (textValue: string, styles: Record<string, string> = {}): NewNode => ({ component: 'Text', label: 'Label', textValue, styles: { color: '#111111', fontSize: '16px', ...styles } });
const button = (label = 'Buy', more: Partial<NewNode> = {}): NewNode => ({
  component: 'Frame',
  label: 'Button',
  styles: { left: '0px', top: '0px', width: '120px', height: '40px', display: 'flex', backgroundColor: '#0000FF' },
  children: [text(label), { component: 'Rectangle', label: 'Icon', styles: { width: '16px', height: '16px', backgroundColor: '#FFFFFF' } }],
  ...more,
});

function setup(nodes: NewNode[] = [button()]) {
  let doc: PaperDocument = createDocument({ name: 'Test' });
  const rootId = doc.pages[doc.pageList[0]!.id]!.rootId;
  const history = new History();
  const you: ActorInfo = { kind: 'user', id: 'you', name: 'You' } as ActorInfo;
  const edit = <T>(fn: (tx: Transaction) => T): T => {
    const tx = new Transaction(doc);
    const result = fn(tx);
    const done = tx.commit();
    doc = done.doc;
    history.record(you, 'Edit', done.patch, done.inverse, doc);
    return result;
  };
  const run = (cmd: EditorCommand): string[] => edit((tx) => (runCommand(tx, cmd, { userName: 'You' }) as { ids?: string[] }).ids ?? []);
  const ids = run({ type: 'createNodes', parentId: rootId, nodes });
  const node = (id: string): NodeRecord => doc.nodes[id]!;
  const kid = (id: string, ...path: number[]) => path.reduce((n, i) => node(n.children[i]!), node(id));
  return {
    ids,
    rootId,
    run,
    edit,
    node,
    kid,
    undo: () => {
      doc = history.undo(you, doc)!.doc;
    },
    get doc() {
      return doc;
    },
    reader: () => readerOf(doc),
    style: (id: string, styles: Record<string, string | null>) => run({ type: 'updateStyles', updates: [{ nodeIds: [id], styles }] }),
    say: (id: string, value: string) => run({ type: 'setText', nodeId: id, text: value }),
  };
}

/** A component made of the first layer, and an instance of it. */
function pair(nodes?: NewNode[]) {
  const t = setup(nodes);
  const main = t.run({ type: 'createComponent', nodeIds: [t.ids[0]!] })[0]!;
  const copy = t.run({ type: 'insertInstance', componentId: main, parentId: t.rootId })[0]!;
  return { ...t, node: t.node, main, copy, doc: () => t.doc };
}

describe('components', () => {
  it('are frames, or what is put into one', () => {
    const t = setup([button(), text('a', { left: '300px', top: '10px' }), text('b', { left: '300px', top: '60px' })]);
    expect(t.run({ type: 'createComponent', nodeIds: [t.ids[0]!] })).toEqual([t.ids[0]]);
    expect(t.node(t.ids[0]!)).toMatchObject({ isComponent: true, label: 'Button' });
    const [wrapped] = t.run({ type: 'createComponent', nodeIds: [t.ids[1]!, t.ids[2]!], boxes: { [t.ids[1]!]: { x: 300, y: 10, width: 50, height: 20 }, [t.ids[2]!]: { x: 300, y: 60, width: 70, height: 20 } } });
    expect(t.node(wrapped!)).toMatchObject({ isComponent: true, label: 'Component 1', children: [t.ids[1], t.ids[2]], styles: { left: '300px', top: '10px', width: '70px', height: '70px' } });
    expect(() => t.run({ type: 'createComponent', nodeIds: [t.ids[0]!] })).toThrow(/component already/);
    expect(() => t.run({ type: 'createComponent', nodeIds: [t.ids[1]!] })).toThrow(/part of the component/);
    expect(() => t.run({ type: 'move', moves: [{ nodeId: wrapped!, parentId: t.ids[0]! }] })).toThrow(/can't go into the component/);
  });

  it('are what their copies follow, apart from what was changed on those', () => {
    const t = pair();
    const label = t.kid(t.copy, 0);
    expect(t.node(t.copy)).toMatchObject({ instance: { of: t.main }, label: 'Button' });
    expect(t.node(t.copy).isComponent).toBeUndefined();
    expect(label.instance).toEqual({ of: t.kid(t.main, 0).id });

    t.style(t.main, { backgroundColor: '#FF0000' });
    t.say(t.kid(t.main, 0).id, 'Order');
    expect(t.node(t.copy).styles.backgroundColor).toBe('#FF0000');
    expect(t.node(label.id).textValue).toBe('Order');

    t.say(label.id, 'Pay');
    t.style(label.id, { color: '#00FF00' });
    expect(t.node(label.id).instance!.changed).toEqual(['styles.color', 'text']);
    t.say(t.kid(t.main, 0).id, 'Subscribe');
    t.style(t.kid(t.main, 0).id, { color: '#222222', fontSize: '20px' });
    expect(t.node(label.id)).toMatchObject({ textValue: 'Pay', styles: { color: '#00FF00', fontSize: '20px' } });

    // Set back to what the component has: it follows again.
    t.say(label.id, 'Subscribe');
    expect(t.node(label.id).instance!.changed).toEqual(['styles.color']);
    t.run({ type: 'resetInstances', nodeIds: [t.copy] });
    expect(t.node(label.id)).toMatchObject({ styles: { color: '#222222' }, instance: { of: t.kid(t.main, 0).id } });
    expect(t.node(label.id).instance!.changed).toBeUndefined();
  });

  it('leave it to a copy where it stands', () => {
    const t = pair();
    const { left, top } = t.node(t.copy).styles;
    expect([left, top]).not.toEqual(['0px', '0px']);
    t.style(t.main, { left: '-500px', rotate: '10deg' });
    t.run({ type: 'setFlags', nodeIds: [t.main], isVisible: false });
    expect(t.node(t.copy)).toMatchObject({ isVisible: true, styles: { left, top } });
    expect(t.node(t.copy).styles.rotate).toBeUndefined();
    t.style(t.copy, { left: '900px' });
    expect(t.node(t.copy).instance!.changed).toBeUndefined();
  });

  it('decide which layers a copy has', () => {
    const t = pair();
    t.say(t.kid(t.copy, 0).id, 'Mine');
    t.run({ type: 'createNodes', parentId: t.main, index: 0, nodes: [text('New')] });
    expect(t.node(t.copy).children.map((id) => t.node(id).textValue)).toEqual(['New', 'Mine', undefined]);
    // Moved into a new frame in the component: the copy's layer moves along and keeps its text.
    const own = t.kid(t.copy, 1).id;
    t.run({ type: 'group', nodeIds: [t.kid(t.main, 1).id, t.kid(t.main, 2).id] });
    expect(t.kid(t.copy, 1, 0)).toMatchObject({ id: own, textValue: 'Mine' });
    t.run({ type: 'delete', nodeIds: [t.kid(t.main, 0).id] });
    expect(t.node(t.copy).children).toHaveLength(1);
    expect(Object.values(t.doc().nodes).filter((n) => n.parentId && !t.node(n.parentId)?.children.includes(n.id))).toEqual([]);

    const inner = t.kid(t.copy, 0, 0).id;
    expect(() => t.run({ type: 'createNodes', parentId: t.copy, nodes: [text('x')] })).toThrow(/instance of "Button"/);
    expect(() => t.run({ type: 'move', moves: [{ nodeId: inner, parentId: t.rootId }] })).toThrow(/instance of "Button"/);
    expect(() => t.run({ type: 'insertHtml', parentId: t.copy, html: '<div>x</div>' })).toThrow(/instance of "Button"/);
    expect(() => t.run({ type: 'duplicate', nodeIds: [inner] })).toThrow(/instance of "Button"/);
    t.run({ type: 'delete', nodeIds: [inner] });
    expect(t.node(inner)).toMatchObject({ isVisible: false, instance: { changed: ['text', 'visible'] } });
  });

  it('are copied as instances, and instances with their changes', () => {
    const t = pair();
    const [again] = t.run({ type: 'duplicate', nodeIds: [t.main] });
    expect(t.node(again!)).toMatchObject({ instance: { of: t.main } });
    expect(t.node(again!).isComponent).toBeUndefined();
    t.say(t.kid(t.copy, 0).id, 'Mine');
    const [third] = t.run({ type: 'duplicate', nodeIds: [t.copy], place: { [t.copy]: { styles: { left: '700px', width: '300px' } } } });
    expect(t.node(third!).instance).toEqual({ of: t.main, changed: ['styles.width'] });
    expect(t.kid(third!, 0)).toMatchObject({ textValue: 'Mine', instance: { of: t.kid(t.main, 0).id, changed: ['text'] } });
    // A layer copied out of an instance is a layer of its own.
    const [loose] = t.run({ type: 'duplicate', nodeIds: [t.kid(t.copy, 0).id], place: { [t.kid(t.copy, 0).id]: { parentId: t.rootId } } });
    expect(t.node(loose!)).toMatchObject({ textValue: 'Mine', parentId: t.rootId });
    expect(t.node(loose!).instance).toBeUndefined();
    const page = t.edit((tx) => duplicatePage(tx, tx.getPageList()[0]!.id));
    expect(t.node(page.rootId).children.map((id) => t.node(id).instance?.of)).toEqual([t.main, t.main, t.main, t.main, undefined].slice(0, t.node(page.rootId).children.length));
  });

  it('can hold instances of others, which follow along', () => {
    const t = pair([button(), { component: 'Frame', label: 'Card', styles: { left: '500px', top: '0px', width: '300px', height: '200px', display: '*' }, children: [text('Title')] }]);
    const card = t.run({ type: 'createComponent', nodeIds: [t.ids[1]!] })[0]!;
    const inCard = t.run({ type: 'insertInstance', componentId: t.main, parentId: card, at: { x: 10, y: 20 } })[0]!;
    t.say(t.kid(inCard, 0).id, 'In card');
    const cardCopy = t.run({ type: 'insertInstance', componentId: card, parentId: t.rootId })[0]!;
    const nested = t.kid(cardCopy, 1);
    expect(nested).toMatchObject({ instance: { of: inCard }, styles: { left: '10px', top: '20px' } });
    expect(componentOf(t.reader(), nested)!.id).toBe(t.main);
    expect(t.kid(nested.id, 0).textValue).toBe('In card');

    // Two steps down: button → card → copy of the card.
    t.style(t.main, { backgroundColor: '#123456' });
    t.style(t.kid(t.main, 0).id, { fontSize: '30px' });
    expect(t.node(inCard).styles.backgroundColor).toBe('#123456');
    expect(t.node(nested.id).styles.backgroundColor).toBe('#123456');
    expect(t.kid(nested.id, 0).styles.fontSize).toBe('30px');
    t.say(t.kid(nested.id, 0).id, 'Mine');
    t.say(t.kid(inCard, 0).id, 'Other');
    expect(t.kid(nested.id, 0).textValue).toBe('Mine');

    expect(() => t.run({ type: 'insertInstance', componentId: card, parentId: t.main })).toThrow(/can't contain an instance of itself/);
    expect(() => t.run({ type: 'insertInstance', componentId: card, parentId: card })).toThrow(/can't contain an instance of itself/);
    expect(t.node(t.main).children).toHaveLength(2);

    // Detaching the outer one leaves an instance of the inner one, with what both had changed.
    t.run({ type: 'detach', nodeIds: [cardCopy] });
    expect(t.node(cardCopy).instance).toBeUndefined();
    expect(t.node(nested.id).instance).toEqual({ of: t.main });
    expect(t.kid(nested.id, 0).instance).toEqual({ of: t.kid(t.main, 0).id, changed: ['text'] });
    t.style(t.main, { backgroundColor: '#654321' });
    expect(t.node(nested.id).styles.backgroundColor).toBe('#654321');
  });

  it('let go of their instances when they are deleted or turned back, and take them back with undo', () => {
    const t = pair();
    t.run({ type: 'delete', nodeIds: [t.main] });
    expect(t.node(t.copy).instance).toBeUndefined();
    expect(t.kid(t.copy, 0).instance).toBeUndefined();
    t.undo();
    expect(t.node(t.copy).instance).toEqual({ of: t.main });
    t.run({ type: 'detach', nodeIds: [t.main] });
    expect(t.node(t.main).isComponent).toBeUndefined();
    expect(subtreeOf(t.reader(), t.copy).some((n) => n.instance)).toBe(false);
  });

  it('can be swapped, keeping changes to layers both have', () => {
    const t = pair([button(), button('Cancel', { label: 'Ghost button', styles: { left: '0px', top: '200px', width: '90px', height: '30px', display: 'flex' } })]);
    const ghost = t.run({ type: 'createComponent', nodeIds: [t.ids[1]!] })[0]!;
    t.say(t.kid(t.copy, 0).id, 'Mine');
    t.style(t.copy, { left: '900px' });
    t.run({ type: 'swapInstances', nodeIds: [t.copy], componentId: ghost });
    expect(t.node(t.copy)).toMatchObject({ label: 'Ghost button', styles: { left: '900px', width: '90px' }, instance: { of: ghost } });
    expect(t.node(t.copy).styles.backgroundColor).toBeUndefined();
    expect(t.kid(t.copy, 0)).toMatchObject({ textValue: 'Mine', instance: { of: t.kid(ghost, 0).id, changed: ['text'] } });
    t.say(t.kid(t.main, 0).id, 'No longer followed');
    expect(t.kid(t.copy, 0).textValue).toBe('Mine');
  });

  it('catch up after an undo that left something alone', () => {
    const t = pair();
    // The copy lags behind, as after an undo that skipped it because someone else had edited it.
    const lagging = { ...t.doc(), nodes: { ...t.doc().nodes, [t.main]: { ...t.node(t.main), styles: { ...t.node(t.main).styles, backgroundColor: '#ABCDEF' } } } };
    const tx = new Transaction(lagging);
    tx.followChanges([t.main]);
    expect(tx.commit().doc.nodes[t.copy]!.styles.backgroundColor).toBe('#ABCDEF');
  });

  it('are pasted as instances into their own file, and as they are into another', () => {
    const t = pair();
    t.say(t.kid(t.copy, 0).id, 'Mine');
    t.style(t.copy, { width: '200px' });
    const copied = nodesToHtml(t.reader(), [t.copy], { fileId: t.doc().id });
    t.style(t.main, { backgroundColor: '#00FFFF' });
    const [pasted] = t.run({ type: 'insertHtml', parentId: t.rootId, html: copied });
    expect(t.node(pasted!)).toMatchObject({ instance: { of: t.main, changed: ['styles.width'] }, styles: { width: '200px', backgroundColor: '#00FFFF' } });
    expect(t.kid(pasted!, 0)).toMatchObject({ textValue: 'Mine', instance: { changed: ['text'] } });
    expect(t.kid(pasted!, 1).instance).toEqual({ of: t.kid(t.main, 1).id });

    const main = nodesToHtml(t.reader(), [t.main], { fileId: t.doc().id });
    expect(t.node(t.run({ type: 'insertHtml', parentId: t.rootId, html: main })[0]!).instance).toEqual({ of: t.main });
    const other = setup([]);
    const [theirs] = other.run({ type: 'insertHtml', parentId: other.rootId, html: main });
    expect(other.node(theirs!)).toMatchObject({ isComponent: true, label: 'Button' });
    const [plain] = other.run({ type: 'insertHtml', parentId: other.rootId, html: copied });
    expect(other.node(plain!).instance).toBeUndefined();
    expect(other.kid(plain!, 0).textValue).toBe('Mine');
    // Copied for elsewhere, the markup has nothing of this in it.
    expect(nodesToHtml(t.reader(), [t.copy])).not.toMatch(/paper-(of|file|component|changed)/);
  });

  it('are written as HTML with paper-node, and copied with x-paper-clone', () => {
    const t = setup([]);
    const [chip] = t.run({ type: 'insertHtml', parentId: t.rootId, html: '<div paper-node="Component" layer-name="Chip" style="display:flex;padding:8px"><span style="color:#111">Tag</span></div>' });
    expect(t.node(chip!)).toMatchObject({ component: 'Frame', isComponent: true, label: 'Chip' });
    const [row] = t.run({
      type: 'insertHtml',
      parentId: t.rootId,
      html: `<div style="display:flex;gap:4px"><x-paper-clone node-id="${chip}"></x-paper-clone><x-paper-clone node-id="${chip}" style="background-color:#eee"></x-paper-clone></div>`,
    });
    expect(t.node(row!).children.map((id) => t.node(id).instance)).toEqual([{ of: chip }, { of: chip, changed: ['styles.backgroundColor'] }]);
  });

  it('show in what agents read', () => {
    const t = pair();
    t.say(t.kid(t.copy, 0).id, 'Mine');
    const pageId = t.doc().pageList[0]!.id;
    expect(basicInfo(t.reader(), { pageId, activePageId: pageId, layout: null, url: '' }).components).toEqual([{ id: t.main, name: 'Button', width: 120, height: 40, instanceCount: 1 }]);
    expect(nodeInfo(t.reader(), t.node(t.main), null)).toMatchObject({ isComponent: true, instanceIds: [t.copy] });
    expect(nodeInfo(t.reader(), t.node(t.copy), null)).toMatchObject({ instanceOf: { componentId: t.main, name: 'Button' } });
    expect(nodeInfo(t.reader(), t.kid(t.copy, 0), null)).toMatchObject({ inInstance: t.copy, overrides: ['text'] });
    expect(treeSummary(t.reader(), t.node(t.rootId), 1, null).summary).toMatch(/\[component\]\n[^[]*\[instance of "Button"\]/);
  });

  it('stay quick with many instances', () => {
    const t = pair();
    t.run({ type: 'repeat', nodeIds: [t.copy], copies: Array.from({ length: 500 }, (_, i) => ({ [t.copy]: { styles: { left: `${i * 200}px` } } })) });
    const start = performance.now();
    t.style(t.main, { backgroundColor: '#101010' });
    expect(performance.now() - start).toBeLessThan(500);
    expect(Object.values(t.doc().nodes).filter((n) => n.instance?.of === t.main && n.styles.backgroundColor === '#101010')).toHaveLength(501);
  });
});
