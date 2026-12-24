import { describe, expect, it } from 'vitest';
import {
  artboardFrameOf,
  artboardOf,
  basicInfo,
  createArtboard,
  createDocument,
  importHtml,
  isArtboard,
  nodeInfo,
  nodesToHtml,
  placer,
  readerOf,
  renderNodeHtml,
  identityUrls,
  runCommand,
  Transaction,
  treeSummary,
  type EditorCommand,
  type NewNode,
  type PaperDocument,
} from '../index.ts';

const frame = (left: number, top: number, width: number, height: number, more: Partial<NewNode> = {}): NewNode => ({
  component: 'Frame',
  styles: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, display: '*', backgroundColor: '#FFFFFF' },
  ...more,
});

function setup(nodes: NewNode[]) {
  let doc: PaperDocument = createDocument({ name: 'Test' });
  const pageId = doc.pageList[0]!.id;
  const rootId = doc.pages[pageId]!.rootId;
  const edit = <T>(fn: (tx: Transaction) => T): T => {
    const tx = new Transaction(doc);
    const result = fn(tx);
    doc = tx.commit().doc;
    return result;
  };
  const run = <T = { ids: string[] }>(cmd: EditorCommand): T => edit((tx) => runCommand(tx, cmd, { userName: 'You' }) as unknown as T);
  const { ids } = run({ type: 'createNodes', parentId: rootId, nodes });
  const node = (id: string) => doc.nodes[id]!;
  const place = (id: string) => ['left', 'top', 'width', 'height'].map((k) => parseFloat(node(id).styles[k] ?? 'NaN'));
  return { ids, rootId, pageId, run, edit, node, place, reader: () => readerOf(doc) };
}

describe('sections', () => {
  it('go around the layers they are made of, which stay where they are', () => {
    const t = setup([frame(0, 0, 100, 100), frame(500, 500, 10, 10), frame(200, 50, 100, 200)]);
    const { ids } = t.run({ type: 'section', parentId: t.rootId, nodeIds: [t.ids[2]!, t.ids[0]!] });
    const section = t.node(ids[0]!);
    expect(section).toMatchObject({ component: 'Frame', isSection: true, label: 'Section 1', children: [t.ids[0], t.ids[2]] });
    expect(t.place(section.id)).toEqual([-40, -40, 380, 330]);
    expect(t.place(t.ids[0]!)).toEqual([40, 40, 100, 100]);
    expect(t.place(t.ids[2]!)).toEqual([240, 90, 100, 200]);
    expect(t.node(t.rootId).children).toEqual([section.id, t.ids[1]]);
    expect(t.run({ type: 'section', parentId: t.rootId, nodeIds: [], rect: { x: 5, y: 6, width: 70, height: 80 } }).ids.map((id) => [t.node(id).label, ...t.place(id)])).toEqual([['Section 2', 5, 6, 70, 80]]);
  });

  it('leave what is in them artboards', () => {
    const t = setup([frame(0, 0, 100, 100, { children: [frame(1, 2, 3, 4)] })]);
    const board = t.ids[0]!;
    const inner = t.node(board).children[0]!;
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [board], label: 'Login' }).ids;
    const r = t.reader();
    expect([board, inner, section!].map((id) => isArtboard(r, t.node(id)))).toEqual([true, false, false]);
    expect(artboardOf(r, inner)?.id).toBe(board);
    expect(artboardOf(r, section!)).toBeNull();
    expect(artboardFrameOf(r, t.node(board))).toBeNull();
    const info = basicInfo(r, { pageId: t.pageId, activePageId: t.pageId, layout: null, url: '' }) as unknown as { artboards: unknown[]; sections: unknown[]; artboardCount: number };
    expect(info.artboards).toMatchObject([{ id: board, sectionId: section, worldX: 0, worldY: 0 }]);
    expect(info.sections).toMatchObject([{ id: section, name: 'Login', worldX: -40, worldY: -40, width: 180, height: 180 }]);
    expect(nodeInfo(r, t.node(section!), null)).toMatchObject({ isSection: true, artboardId: null });
    expect(treeSummary(r, t.node(t.rootId), 2, null).summary).toContain('Frame "Login" (' + section + ') 180×180 [section]');
  });

  it('only stand on the canvas', () => {
    const t = setup([frame(0, 0, 100, 100, { children: [frame(1, 2, 3, 4)] }), frame(200, 0, 100, 100)]);
    const [a, b] = t.ids as [string, string];
    expect(() => t.run({ type: 'section', parentId: a, nodeIds: [] })).toThrow(/sections go on the canvas/);
    expect(() => t.run({ type: 'section', parentId: t.rootId, nodeIds: [t.node(a).children[0]!] })).toThrow(/not on the same canvas/);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [b] }).ids as [string];
    expect(() => t.run({ type: 'move', moves: [{ nodeId: section, parentId: a }] })).toThrow(/it can only be on the canvas/);
    expect(() => t.run({ type: 'group', nodeIds: [section, a] })).toThrow(/can’t be grouped/);
    const [outer] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [section, a] }).ids as [string];
    expect(t.node(section)).toMatchObject({ parentId: outer, isSection: true });
    // Never a flex layout, whatever is asked for.
    t.run({ type: 'updateStyles', updates: [{ nodeIds: [section], styles: { display: 'flex', backgroundColor: '#FF0000' } }] });
    expect(t.node(section).styles).toMatchObject({ display: '*', backgroundColor: '#FF0000' });
  });

  it('find room for new artboards and grow', () => {
    const t = setup([]);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [], rect: { x: 1000, y: 1000, width: 300, height: 200 } }).ids as [string];
    const add = () => t.edit((tx) => createArtboard(tx, section, { name: 'Home', styles: { width: '390px', height: '844px' }, placer: placer(tx, section) }).id);
    const first = add();
    expect(t.place(first)).toEqual([40, 40, 390, 844]);
    expect(t.place(section)).toEqual([1000, 1000, 470, 924]);
    const second = add();
    expect(t.place(second)).toEqual([470, 40, 390, 844]);
    const [copy] = t.run({ type: 'duplicate', nodeIds: [first], offset: { x: 16, y: 16 } }).ids as [string];
    expect(t.node(copy).parentId).toBe(section);
    expect(t.place(copy)).toEqual([470, 924, 390, 844]);
    expect(t.place(section)).toEqual([1000, 1000, 900, 1808]);
  });

  it('take in a layer moved to them, in a free spot unless it already stands there', () => {
    const t = setup([frame(2000, 0, 100, 100), frame(60, 60, 50, 50)]);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [], rect: { x: 0, y: 0, width: 300, height: 300 } }).ids as [string];
    t.run({ type: 'move', moves: [{ nodeId: t.ids[1]!, parentId: section }, { nodeId: t.ids[0]!, parentId: section }] });
    expect(t.place(t.ids[1]!)).toEqual([60, 60, 50, 50]);
    expect(t.place(t.ids[0]!)).toEqual([150, 60, 100, 100]);
    expect(t.place(section)).toEqual([0, 0, 300, 300]);
  });

  it('come apart into what is in them', () => {
    const t = setup([frame(10, 20, 100, 100)]);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: t.ids }).ids as [string];
    t.run({ type: 'ungroup', nodeIds: [section] });
    expect(t.node(t.rootId).children).toEqual(t.ids);
    expect(t.place(t.ids[0]!)).toEqual([10, 20, 100, 100]);
  });

  it('survive copy and paste, and become a frame inside a design', () => {
    const t = setup([frame(0, 0, 100, 100, { children: [{ component: 'Text', textValue: 'Hi', styles: { left: '5px', top: '5px' } }] }), frame(500, 0, 400, 400)]);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: [t.ids[0]!], label: 'Login' }).ids as [string];
    const html = nodesToHtml(t.reader(), [section]);
    expect(html).toContain('paper-node="Section"');
    expect(importHtml(html).roots[0]).toMatchObject({ isSection: true, label: 'Login', children: [{ styles: { left: '40px', top: '40px' } }] });
    const [pasted] = t.run({ type: 'insertHtml', parentId: t.rootId, html }).ids as [string];
    expect(t.node(pasted)).toMatchObject({ isSection: true, label: 'Login' });
    expect(t.place(t.node(pasted).children[0]!)).toEqual([40, 40, 100, 100]);
    const [inFrame] = t.run({ type: 'insertHtml', parentId: t.ids[1]!, html, at: { x: 1, y: 1 } }).ids as [string];
    expect(t.node(inFrame).isSection).toBeUndefined();
  });

  it('place frames in them by left and top, like the canvas does', () => {
    const t = setup([frame(0, 0, 100, 100), frame(200, 0, 100, 100)]);
    const [section] = t.run({ type: 'section', parentId: t.rootId, nodeIds: t.ids }).ids as [string];
    const html = renderNodeHtml(t.reader(), t.node(section), identityUrls);
    expect(html.match(/position: absolute/g)).toHaveLength(3);
    // The same for freeform frames in a freeform frame: they never push each other away.
    const u = setup([frame(0, 0, 100, 100, { children: [frame(0, 0, 10, 10), frame(20, 20, 10, 10)] })]);
    expect(renderNodeHtml(u.reader(), u.node(u.ids[0]!), identityUrls).match(/position: absolute/g)).toHaveLength(3);
  });
});
