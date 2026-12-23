import { describe, expect, it } from 'vitest';
import { createDocument, paintSvg, readSvgPaint, runCommand, scaleValue, Transaction, type EditorCommand, type NewNode, type PaperDocument } from '../index.ts';

const ctx = { userName: 'You' };

/** A document with these layers on its page, and a way to run commands on it. */
function setup(nodes: NewNode[]) {
  let doc: PaperDocument = createDocument({ name: 'Test' });
  const rootId = doc.pages[doc.pageList[0]!.id]!.rootId;
  const run = <T = Record<string, unknown>>(cmd: EditorCommand): T => {
    const tx = new Transaction(doc);
    const result = runCommand(tx, cmd, ctx);
    doc = tx.commit().doc;
    return result as unknown as T;
  };
  const { ids } = run<{ ids: string[] }>({ type: 'createNodes', parentId: rootId, nodes });
  return { ids, run, rootId, node: (id: string) => doc.nodes[id]!, page: () => doc.pages[doc.pageList[0]!.id]!, children: () => doc.nodes[rootId]!.children };
}

const rect = (left: number, top: number, width = 100, height = 50, more = {}): NewNode => ({
  component: 'Rectangle',
  styles: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, ...more },
});

describe('scale', () => {
  it('multiplies px lengths and nothing else', () => {
    expect(scaleValue('0px 4px 12.5px rgba(0, 0, 0, 0.1)', 2)).toBe('0px 8px 25px rgba(0, 0, 0, 0.1)');
    expect(scaleValue('1.5', 2)).toBe('1.5');
    expect(scaleValue('50%', 2)).toBe('50%');
    expect(scaleValue('calc(100% - 20px)', 0.5)).toBe('calc(100% - 10px)');
    expect(scaleValue('url("/media/a-10px.png") 5px', 2)).toBe('url("/media/a-10px.png") 10px');
    expect(scaleValue('var(--gap-4px)', 2)).toBe('var(--gap-4px)');
  });

  it('scales a frame with its text, and keeps it where it is', () => {
    const t = setup([
      {
        component: 'Frame',
        styles: { left: '40px', top: '20px', width: '200px', height: '100px', display: '*', borderRadius: '8px' },
        children: [{ component: 'Text', textValue: 'Hi', styles: { left: '10px', top: '10px', fontSize: '16px', lineHeight: '24px', letterSpacing: '0.02em' } }],
      },
    ]);
    const [id] = t.ids as [string];
    t.run({ type: 'scale', items: [{ nodeId: id, factor: 1.5 }] });
    expect(t.node(id).styles).toMatchObject({ left: '40px', top: '20px', width: '300px', height: '150px', borderRadius: '12px' });
    expect(t.node(t.node(id).children[0]!).styles).toMatchObject({ left: '15px', top: '15px', fontSize: '24px', lineHeight: '36px', letterSpacing: '0.02em' });
    t.run({ type: 'scale', items: [{ nodeId: id, factor: 2, styles: { left: '0px' } }] });
    expect(t.node(id).styles).toMatchObject({ left: '0px', top: '20px', width: '600px' });
    expect(() => t.run({ type: 'scale', items: [{ nodeId: id, factor: 0 }] })).toThrow(/more than 0/);
  });
});

describe('repeat', () => {
  it('makes every copy in one step, in reading order after its source', () => {
    const t = setup([rect(0, 0), rect(500, 0)]);
    const [a, b] = t.ids as [string, string];
    const { ids } = t.run<{ ids: string[] }>({ type: 'repeat', nodeIds: [a], copies: [{ [a]: { styles: { left: '120px' } } }, { [a]: { styles: { left: '240px' } } }] });
    expect(ids.map((id) => t.node(id).styles.left)).toEqual(['120px', '240px']);
    expect(ids.every((id) => t.node(id).styles.top === '0px')).toBe(true);
    expect(t.children()).toEqual([a, ...ids, b]);
  });
});

describe('mask', () => {
  it('clips the layers above to the box and corners of the bottom one', () => {
    const t = setup([rect(100, 100, 80, 80, { borderRadius: '50%' }), rect(60, 90, 300, 200)]);
    const { ids } = t.run<{ ids: string[] }>({ type: 'mask', nodeIds: [t.ids[1]!, t.ids[0]!] });
    const frame = t.node(ids[0]!);
    expect(frame.children).toEqual(t.ids);
    expect(frame.styles).toMatchObject({ left: '100px', top: '100px', width: '80px', height: '80px', borderRadius: '50%', overflow: 'clip' });
    expect(t.node(t.ids[0]!).styles).toMatchObject({ left: '0px', top: '0px' });
    expect(t.node(t.ids[1]!).styles).toMatchObject({ left: '-40px', top: '-10px' });
  });

  it('masks with the shape of a vector layer', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10L0 10Z"/></svg>';
    const t = setup([{ component: 'SVG', svg, styles: { left: '0px', top: '0px', width: '50px', height: '50px' } }, rect(0, 0)]);
    const { ids } = t.run<{ ids: string[] }>({ type: 'mask', nodeIds: t.ids });
    expect(t.node(ids[0]!).styles.maskImage).toMatch(/^url\("data:image\/svg\+xml,%3Csvg/);
  });

  it('needs a shape and something above it', () => {
    const t = setup([{ component: 'Text', textValue: 'x', styles: { left: '0px', top: '0px' } }, rect(0, 0)]);
    expect(() => t.run({ type: 'mask', nodeIds: [t.ids[1]!] })).toThrow(/at least one layer/);
    expect(() => t.run({ type: 'mask', nodeIds: t.ids })).toThrow(/put a shape at the bottom/);
  });
});

describe('vector paint', () => {
  const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="#111" stroke-width="2"><path d="M4 4h16"/><circle cx="12" cy="12" r="3"/></svg>';

  it('reads what is drawn, following groups and style attributes', () => {
    expect(readSvgPaint(icon)).toEqual({ fill: null, stroke: '#111', strokeWidth: 2 });
    expect(readSvgPaint('<svg><path d="M0 0" style="fill: red"/></svg>')).toEqual({ fill: 'red', stroke: null, strokeWidth: null });
    expect(readSvgPaint('<svg><defs><path fill="blue"/></defs><g fill="green"><path/></g></svg>').fill).toBe('green');
  });

  it('recolours the lines of an outline icon without filling it', () => {
    const next = paintSvg(icon, { stroke: '#0f0', strokeWidth: 3 });
    expect(readSvgPaint(next)).toEqual({ fill: null, stroke: '#0f0', strokeWidth: 3 });
  });

  it('wins over a colour in the style attribute', () => {
    const next = paintSvg('<svg><path style="fill: red; opacity: .5"/></svg>', { fill: 'blue' });
    expect(readSvgPaint(next).fill).toBe('blue');
    expect(next).toContain('opacity: .5');
  });

  it('fills and empties a shape, never a line', () => {
    expect(readSvgPaint(paintSvg('<svg><path fill="red"/></svg>', { fill: null })).fill).toBeNull();
    expect(paintSvg('<svg><line fill="none" stroke="red"/></svg>', { fill: 'blue' })).not.toContain('blue');
  });

  it('refuses markup as a colour, and layers that are not vectors', () => {
    const t = setup([{ component: 'SVG', svg: icon, styles: {} }, rect(0, 0)]);
    expect(() => t.run({ type: 'setSvgPaint', nodeIds: [t.ids[0]!], paint: { fill: '"><script>' } })).toThrow(/isn't a color/);
    expect(() => t.run({ type: 'setSvgPaint', nodeIds: [t.ids[1]!], paint: { fill: 'red' } })).toThrow(/not a vector layer/);
  });
});

describe('guides', () => {
  it('keeps ruler guides on the page, in order and once each', () => {
    const t = setup([]);
    t.run({ type: 'updatePage', pageId: t.page().id, guides: { x: [40, 10.004, 40, Number.NaN], y: [] } });
    expect(t.page().guides).toEqual({ x: [10, 40], y: [] });
    t.run({ type: 'updatePage', pageId: t.page().id, guides: null });
    expect(t.page().guides).toBeUndefined();
  });

  it('puts layout guides on frames only, and copies them with the frame', () => {
    const t = setup([{ component: 'Frame', styles: { width: '1200px', height: '800px', display: '*' } }, rect(0, 0)]);
    const [frame, shape] = t.ids as [string, string];
    t.run({ type: 'setLayoutGuides', nodeIds: [frame], guides: [{ type: 'columns', count: 12.4, gutter: 24, margin: -5 }, { type: 'grid', size: 0 }] });
    expect(t.node(frame).layoutGuides).toEqual([{ type: 'columns', count: 12, gutter: 24, margin: 0 }, { type: 'grid', size: 1 }]);
    const { ids } = t.run<{ ids: string[] }>({ type: 'duplicate', nodeIds: [frame] });
    expect(t.node(ids[0]!).layoutGuides).toEqual(t.node(frame).layoutGuides);
    expect(t.node(ids[0]!).layoutGuides).not.toBe(t.node(frame).layoutGuides);
    expect(() => t.run({ type: 'setLayoutGuides', nodeIds: [shape], guides: [] })).toThrow(/only frames/);
  });
});

describe('several layers in one step', () => {
  it('renames and rewrites text', () => {
    const t = setup([{ component: 'Text', textValue: 'One', styles: {} }, { component: 'Text', textValue: 'Two', styles: {} }]);
    t.run({ type: 'renameLayers', items: t.ids.map((nodeId, i) => ({ nodeId, name: `Label ${i + 1}` })) });
    t.run({ type: 'setTexts', items: [{ nodeId: t.ids[0]!, text: 'Uno' }, { nodeId: t.ids[1]!, text: 'Dos' }] });
    expect(t.ids.map((id) => [t.node(id).label, t.node(id).textValue])).toEqual([['Label 1', 'Uno'], ['Label 2', 'Dos']]);
  });
});
