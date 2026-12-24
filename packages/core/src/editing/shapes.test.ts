import { describe, expect, it } from 'vitest';
import { createDocument, pathBounds, readSvgPaint, readVector, runCommand, Transaction, type EditorCommand, type NewNode, type PaperDocument } from '../index.ts';
import { boxBorder, boxFill, layerMatrix, shadowFilter } from '../vector/css-shape.ts';

const near = (n: number) => expect.closeTo(n, 1);

function setup(nodes: NewNode[]) {
  let doc: PaperDocument = createDocument({ name: 'Test' });
  const rootId = doc.pages[doc.pageList[0]!.id]!.rootId;
  const run = <T = Record<string, unknown>>(cmd: EditorCommand): T => {
    const tx = new Transaction(doc);
    const result = runCommand(tx, cmd, { userName: 'You' });
    doc = tx.commit().doc;
    return result as unknown as T;
  };
  const { ids } = run<{ ids: string[] }>({ type: 'createNodes', parentId: rootId, nodes });
  const combine = (operation: Extract<EditorCommand, { type: 'combine' }>['operation'], nodeIds = ids) => {
    const made = run<{ ids: string[] }>({ type: 'combine', nodeIds, operation });
    return doc.nodes[made.ids[0]!]!;
  };
  return { ids, run, combine, node: (id: string) => doc.nodes[id]!, children: () => doc.nodes[rootId]!.children };
}

const rect = (left: number, top: number, width: number, height: number, more: Record<string, string> = {}): NewNode => ({
  component: 'Rectangle',
  styles: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, backgroundColor: '#D9D9D9', ...more },
});
const vector = (left: number, top: number, width: number, height: number, svg: string, more: Record<string, string> = {}): NewNode => ({
  component: 'SVG',
  svg,
  styles: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, ...more },
});
const all = (svg: string | undefined) => readVector(svg ?? '').shapes.flatMap((s) => s.paths);

describe('combining layers', () => {
  it('makes one vector in the place of all, with the look of the top one', () => {
    const t = setup([rect(500, 500, 10, 10), rect(100, 100, 100, 100), rect(150, 150, 100, 100, { backgroundColor: 'red', opacity: '0.5' }), rect(0, 0, 5, 5)]);
    const [first, a, b, last] = t.ids as [string, string, string, string];
    const made = t.combine('union', [b, a]);
    expect(made).toMatchObject({ component: 'SVG', label: 'Union', styles: { left: '100px', top: '100px', width: '150px', height: '150px', opacity: '0.5' } });
    expect(readSvgPaint(made.svg!)).toMatchObject({ fill: 'red', stroke: null });
    expect(t.children()).toEqual([first, made.id, last]);
    expect(t.node(a)).toBeUndefined();
  });

  it('cuts the ones above out of the bottom one, and keeps its look', () => {
    const t = setup([rect(0, 0, 100, 100, { backgroundColor: 'blue' }), rect(30, 30, 40, 40, { borderRadius: '50%', backgroundImage: 'url("/media/a.png")' })]);
    const made = t.combine('subtract');
    expect(readSvgPaint(made.svg!).fill).toBe('blue');
    expect(all(made.svg)).toHaveLength(2);
    expect(made.svg).toContain('fill-rule="evenodd"');
  });

  it('knows how layers are turned and flipped', () => {
    const t = setup([rect(0, 0, 100, 20, { rotate: '90deg' }), rect(45, 0, 10, 10)]);
    expect(t.combine('union').styles).toMatchObject({ left: '40px', top: '-40px', width: '20px', height: '100px' });
    const f = setup([vector(0, 0, 100, 100, '<svg viewBox="0 0 10 10"><path d="M0 0L5 0L5 10L0 10Z"/></svg>', { transform: 'scaleX(-1)' }), rect(80, 0, 20, 10)]);
    expect(f.combine('union').styles).toMatchObject({ left: '50px', width: '50px' });
  });

  it('combines vectors as they are drawn on the canvas, groups included', () => {
    const icon = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12"/></svg>';
    const t = setup([
      vector(0, 0, 48, 24, icon),
      { component: 'Frame', styles: { left: '100px', top: '0px', width: '50px', height: '50px', display: '*' }, children: [rect(10, 10, 10, 10), rect(20, 10, 10, 10)] },
    ]);
    const made = t.combine('union');
    // The circle keeps its proportions in the middle of its wide layer.
    expect(made.styles).toMatchObject({ left: '12px', top: '0px', width: '118px', height: '24px' });
    expect(all(made.svg)).toHaveLength(2);
  });

  it('leaves room for lines', () => {
    const t = setup([rect(0, 0, 50, 50), rect(20, 20, 50, 50, { border: '4px solid #111' })]);
    const made = t.combine('union');
    expect(made.styles).toMatchObject({ left: '-2px', top: '-2px', width: '74px', height: '74px' });
    expect(readSvgPaint(made.svg!)).toEqual({ fill: '#D9D9D9', stroke: '#111', strokeWidth: 4 });
  });

  it('says why it can’t', () => {
    const line = '<svg viewBox="0 0 10 10" fill="none"><path d="M0 0L10 10" stroke="red"/></svg>';
    expect(() => setup([rect(0, 0, 10, 10)]).combine('union')).toThrow(/at least two/);
    expect(() => setup([rect(0, 0, 10, 10), rect(50, 0, 10, 10)]).combine('intersect')).toThrow(/don’t overlap/);
    expect(() => setup([rect(0, 0, 10, 10), rect(0, 0, 10, 10)]).combine('subtract')).toThrow(/Nothing would be left/);
    expect(() => setup([rect(0, 0, 10, 10), vector(0, 0, 10, 10, line)]).combine('union')).toThrow(/no closed shape/);
    expect(() => setup([rect(0, 0, 10, 10), { component: 'Text', textValue: 'Hi', styles: { left: '0px', top: '0px', width: '10px', height: '10px' } }]).combine('union')).toThrow(/"Hi" is a Text layer/);
    expect(() => setup([rect(0, 0, 10, 10), rect(5, 0, 10, 10, { backgroundImage: 'url("/a.png")' })]).combine('union')).toThrow(/use it as a mask/);
    const boxed = setup([rect(0, 0, 10, 10), { component: 'Frame', styles: { left: '0px', top: '0px', width: '50px', height: '50px', display: '*', backgroundColor: 'red' }, children: [rect(0, 0, 5, 5)] }]);
    expect(() => boxed.combine('union')).toThrow(/select the shapes themselves/);
  });

  it('uses measured boxes where styles leave the size open', () => {
    const t = setup([{ component: 'Frame', styles: { left: '0px', top: '0px', width: '200px', display: 'flex' }, children: [{ component: 'Rectangle', styles: { flexGrow: '1', height: '20px' } }, { component: 'Rectangle', styles: { flexGrow: '1', height: '20px', backgroundColor: 'red' } }] }]);
    const kids = t.node(t.ids[0]!).children;
    expect(() => t.combine('union', kids)).toThrow(/has no size/);
    const boxes = { [kids[0]!]: { x: 0, y: 0, width: 100, height: 20 }, [kids[1]!]: { x: 100, y: 0, width: 100, height: 20 } };
    const { ids } = t.run<{ ids: string[] }>({ type: 'combine', nodeIds: kids, operation: 'union', boxes });
    expect(t.node(ids[0]!).styles).toEqual({ flexShrink: '0', width: '200px', height: '20px' });
  });
});

describe('flattening', () => {
  it('turns a box into a path in place', () => {
    const t = setup([rect(10, 20, 100, 50, { borderRadius: '10px', border: '2px solid #111', boxShadow: '0px 4px 10px #0003', rotate: '30deg' })]);
    const made = t.combine('flatten');
    expect(made.id).toBe(t.ids[0]);
    expect(made.component).toBe('SVG');
    expect(made.styles).toEqual({ left: '10px', top: '20px', width: '100px', height: '50px', rotate: '30deg', filter: 'drop-shadow(0px 4px 5px #0003)' });
    expect(pathBounds(all(made.svg))).toEqual({ x: near(1), y: near(1), width: near(98), height: near(48) });
    expect(readSvgPaint(made.svg!)).toEqual({ fill: '#D9D9D9', stroke: '#111', strokeWidth: 2 });
  });

  it('keeps each layer’s paint when there are several', () => {
    const star = '<svg viewBox="0 0 10 10" fill="green"><defs><linearGradient id="g"/></defs><path id="p" d="M0 0L10 0L5 10Z" fill="url(#g)"/></svg>';
    const t = setup([rect(0, 0, 40, 40, { backgroundColor: 'red' }), vector(20, 20, 40, 40, star, { opacity: '0.5' })]);
    const made = t.combine('flatten');
    expect(made).toMatchObject({ label: 'Vector', styles: { left: '0px', top: '0px', width: '60px', height: '60px' } });
    expect(made.svg).toContain('fill="red"');
    expect(made.svg).toContain('id="s1-g"');
    expect(made.svg).toContain('url(#s1-g)');
    expect(made.svg).toContain('opacity="0.5"');
    expect(readVector(made.svg!).shapes[1]!.paths[0]!.points[1]).toEqual({ x: 60, y: 20 });
  });

  it('keeps straight gradients', () => {
    const t = setup([rect(0, 0, 100, 50, { backgroundImage: 'linear-gradient(90deg, #f00 10%, #00f)' })]);
    const { svg } = t.combine('flatten');
    expect(svg).toContain('x1="0" y1="25" x2="100" y2="25"');
    expect(svg).toContain('<stop offset="0.1" stop-color="#f00"/><stop offset="1" stop-color="#00f"/>');
    expect(() => setup([rect(0, 0, 10, 10, { backgroundImage: 'radial-gradient(red, blue)' })]).combine('flatten')).toThrow(/can’t hold/);
  });
});

describe('CSS boxes as shapes', () => {
  const box = { width: 100, height: 50 };

  it('reads fills, borders and shadows', () => {
    expect(boxFill({ background: 'none' }, box)).toEqual({ kind: 'none' });
    expect(boxFill({ background: '#fff' }, box)).toEqual({ kind: 'color', color: '#fff' });
    expect(boxFill({ backgroundImage: 'linear-gradient(to bottom, red, lime 25%, blue, black)' }, box)).toMatchObject({ kind: 'gradient', stops: [{ at: 0 }, { at: 0.25 }, { at: 0.625 }, { at: 1 }] });
    expect(boxFill({ backgroundImage: 'linear-gradient(to top right, red, blue)' }, { width: 100, height: 100 })).toMatchObject({ from: { x: near(0), y: near(100) }, to: { x: near(100), y: near(0) } });
    expect(boxBorder({ border: '1px dashed rgb(0, 0, 0)' })).toEqual({ width: 1, color: 'rgb(0, 0, 0)', dash: 'dashed' });
    expect(boxBorder({ borderWidth: '2px', borderStyle: 'solid', borderColor: 'red' })).toEqual({ width: 2, color: 'red', dash: null });
    expect(boxBorder({ border: 'none' })).toBeNull();
    expect(shadowFilter('inset 0 1px 2px red, 1px 2px 8px 1px rgba(0, 0, 0, 0.2)')).toBe('drop-shadow(1px 2px 4px rgba(0, 0, 0, 0.2))');
  });

  it('turns layers around the point CSS does', () => {
    const m = layerMatrix({ rotate: '90deg', transformOrigin: 'left top' }, box);
    expect(m.map((n) => Math.round(n) || 0)).toEqual([0, 1, -1, 0, 0, 0]);
    expect(layerMatrix({ translate: '10px 50%' }, box).slice(4)).toEqual([10, 25]);
  });
});

describe('editing points', () => {
  const triangle = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" preserveAspectRatio="none" fill="none"><polygon points="0,20 10,0 20,20" fill="red"/></svg>';
  const move = (t: ReturnType<typeof setup>, i: number, to: { x: number; y: number }, box?: { x: number; y: number; width: number; height: number }) => {
    const node = t.node(t.ids[0]!);
    const [shape] = readVector(node.svg!).shapes;
    const paths = shape!.paths.map((p) => ({ ...p, points: p.points.map((q, k) => (k === i ? to : q)) }));
    t.run({ type: 'editVector', nodeId: node.id, edits: [{ index: shape!.index, paths }], box });
    return t.node(node.id);
  };
  /** Where the drawing's points are on the canvas. */
  const onCanvas = (n: { svg?: string; styles: Record<string, string> }) => {
    const v = readVector(n.svg!);
    const [w, h] = [parseFloat(n.styles.width!), parseFloat(n.styles.height!)];
    return v.shapes[0]!.paths[0]!.points.map((p) => ({
      x: near(parseFloat(n.styles.left!) + ((p.x - v.view!.x) * w) / v.view!.width),
      y: near(parseFloat(n.styles.top!) + ((p.y - v.view!.y) * h) / v.view!.height),
    }));
  };

  it('moves one point and lets the box follow, with the others where they were', () => {
    const t = setup([vector(100, 100, 40, 40, triangle)]);
    const after = move(t, 1, { x: 10, y: -10 });
    expect(after.styles).toMatchObject({ left: '100px', top: '80px', width: '40px', height: '60px' });
    expect(onCanvas(after)).toEqual([{ x: near(100), y: near(140) }, { x: near(120), y: near(80) }, { x: near(140), y: near(140) }]);
    expect(move(t, 1, { x: 10, y: 10 }).styles).toMatchObject({ top: '120px', height: '20px' });
  });

  it('leaves the box alone while the drawing stays inside it', () => {
    const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="red"><path d="M8 8L16 8L16 16"/></svg>';
    const t = setup([vector(0, 0, 24, 24, icon)]);
    expect(move(t, 0, { x: 6, y: 6 }).styles).toMatchObject({ left: '0px', width: '24px' });
    expect(move(t, 0, { x: -4, y: 6 }).styles).toMatchObject({ left: '-4.5px', width: '28.5px', height: '24px' });
  });

  it('keeps the other points in place on a turned layer', () => {
    const t = setup([vector(0, 0, 20, 20, triangle, { rotate: '90deg' })]);
    const { styles } = move(t, 1, { x: 10, y: -20 });
    // Turned a quarter, up in the drawing is right on the canvas: 0,20 stays at 0,0 there.
    const [w, h] = [parseFloat(styles.width!), parseFloat(styles.height!)];
    const middle = { x: parseFloat(styles.left!) + w / 2, y: parseFloat(styles.top!) + h / 2 };
    expect({ x: middle.x - h / 2, y: middle.y - w / 2 }).toEqual({ x: near(0), y: near(0) });
    expect(h).toBe(40);
  });

  it('never shrinks a layer in a layout', () => {
    const t = setup([vector(0, 0, 40, 40, triangle)]);
    const frame = t.run<{ ids: string[] }>({ type: 'group', nodeIds: t.ids, styles: { display: 'flex' } });
    expect(t.node(frame.ids[0]!).styles.display).toBe('flex');
    const box = { x: 0, y: 0, width: 40, height: 40 };
    expect(move(t, 1, { x: 10, y: 10 }, box).styles).toMatchObject({ width: '40px', height: '40px' });
    const grown = move(t, 1, { x: 10, y: -10 }, box).styles;
    expect(grown).toMatchObject({ width: '40px', height: '60px' });
    expect(grown.left).toBeUndefined();
  });

  it('takes the layer out with its last shape, and refuses shapes that aren’t there', () => {
    const t = setup([vector(0, 0, 20, 20, triangle), rect(0, 0, 10, 10)]);
    expect(() => t.run({ type: 'editVector', nodeId: t.ids[0]!, edits: [{ index: 4, paths: [] }] })).toThrow(/no shape 4/);
    expect(() => t.run({ type: 'editVector', nodeId: t.ids[1]!, edits: [] })).toThrow(/flatten it first/);
    t.run({ type: 'editVector', nodeId: t.ids[0]!, edits: [{ index: 0, paths: [] }] });
    expect(t.node(t.ids[0]!)).toBeUndefined();
  });
});
