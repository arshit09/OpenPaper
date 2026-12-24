import { useMemo, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  LayoutGrid,
  Plus,
  RotateCwSquare,
  SquaresExclude,
  SquaresIntersect,
  SquaresSubtract,
  SquaresUnite,
  TrianglesCenterlineDashedHorizontal,
  TrianglesCenterlineDashedVertical,
  VectorSquare,
  X,
} from 'lucide-react';
import { findFreeSpot, FREEFORM_DISPLAY, pxValue, readSvgPaint, type LayoutGuide, type NodeRecord, type SvgPaintPatch } from '@openpaper/core';
import { camera, setState, useEditor } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { Select } from '../../ui/Select.tsx';
import { artboards, isPositioned, px, reveal, shiftStyles } from '../actions.ts';
import { unionRects, viewportRect, worldRectOf, type Rect } from '../canvas/geometry.ts';
import { commandById, runCommand } from '../commands.ts';
import { hasPoints } from '../shape-actions.ts';
import { setPrefs, useView } from '../view-prefs.ts';
import { apply, ColorInput, NumberField, Section } from './fields.tsx';

// ---- lining up ----------------------------------------------------------------------------------------------

const ARRANGE: Array<{ id: string; icon: typeof Plus; needs: 'one' | 'placed' | 'three' | 'tidy' } | null> = [
  { id: 'align-left', icon: AlignStartVertical, needs: 'placed' },
  { id: 'align-center-x', icon: AlignCenterVertical, needs: 'placed' },
  { id: 'align-right', icon: AlignEndVertical, needs: 'placed' },
  { id: 'align-top', icon: AlignStartHorizontal, needs: 'placed' },
  { id: 'align-center-y', icon: AlignCenterHorizontal, needs: 'placed' },
  { id: 'align-bottom', icon: AlignEndHorizontal, needs: 'placed' },
  null,
  { id: 'distribute-x', icon: AlignHorizontalSpaceAround, needs: 'three' },
  { id: 'distribute-y', icon: AlignVerticalSpaceAround, needs: 'three' },
  { id: 'tidy', icon: LayoutGrid, needs: 'tidy' },
  { id: 'flip-x', icon: TrianglesCenterlineDashedVertical, needs: 'one' },
  { id: 'flip-y', icon: TrianglesCenterlineDashedHorizontal, needs: 'one' },
  { id: 'rotate-right', icon: RotateCwSquare, needs: 'one' },
];

/** Align, distribute, tidy, flip and turn. What the selection can't do is greyed out. */
export function ArrangeRow({ nodes }: { nodes: NodeRecord[] }) {
  const doc = useEditor((s) => s.doc);
  const placed = nodes.filter((n) => !n.isLocked && isPositioned(n));
  const alone = nodes.length === 1 && doc?.nodes[nodes[0]!.parentId ?? '']?.component === 'PageRoot';
  const can = {
    one: nodes.some((n) => !n.isLocked),
    placed: placed.length > 0 && !alone,
    three: placed.length > 2,
    tidy: placed.length > 1 || (nodes.length === 1 && nodes[0]!.children.length > 1),
  };
  const half = ARRANGE.indexOf(null);
  return (
    <div className="op-align-row" role="toolbar" aria-label="Arrange">
      {[ARRANGE.slice(0, half), ARRANGE.slice(half + 1)].map((row, i) => (
        <div key={i}>
          {row.map((b) => {
            const { id, icon: Icon, needs } = b!;
            const c = commandById(id)!;
            return (
              <button key={id} className="op-icon-btn small" title={`${c.label}${c.keys ? ` (${c.keys})` : ''}`} aria-label={c.label} disabled={!can[needs]} onClick={() => runCommand(c)}>
                <Icon size={14} />
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const COMBINE = [
  { id: 'union', icon: SquaresUnite },
  { id: 'subtract', icon: SquaresSubtract },
  { id: 'intersect', icon: SquaresIntersect },
  { id: 'exclude', icon: SquaresExclude },
  { id: 'flatten', icon: VectorSquare },
];

/** One shape out of several, when all of them have one. */
export function CombineRow({ nodes }: { nodes: NodeRecord[] }) {
  const doc = useEditor((s) => s.doc);
  const isShape = (n: NodeRecord | undefined): boolean => !!n && (hasPoints(n) || (n.component === 'Frame' && n.styles.backgroundColor === undefined && n.children.every((id) => isShape(doc?.nodes[id]))));
  if (nodes.length < 2 || !nodes.every(isShape)) return null;
  return (
    <div className="op-combine-row" role="toolbar" aria-label="Combine shapes">
      {COMBINE.map(({ id, icon: Icon }) => {
        const c = commandById(id)!;
        return (
          <button key={id} className="op-icon-btn small" title={`${c.label}${c.keys ? ` (${c.keys})` : ''}`} aria-label={c.label} onClick={() => runCommand(c)}>
            <Icon size={14} />
          </button>
        );
      })}
    </div>
  );
}

// ---- scaling ------------------------------------------------------------------------------------------------

/** With the Scale tool: everything in the selection grows by a factor. */
export function ScaleSection({ nodes }: { nodes: NodeRecord[] }) {
  // Every factor is from the size of now, so the field goes back to 1.
  const [round, setRound] = useState(0);
  const scale = (factor: number) => {
    setRound(round + 1);
    const items = nodes.filter((n) => !n.isLocked).map((n) => ({ n, box: worldRectOf(n.id) }));
    const all = unionRects(items.map((i) => i.box).filter((b): b is Rect => !!b));
    if (!all || !items.length) return;
    // Several layers grow away from the top left corner they share.
    void command({
      type: 'scale',
      items: items.map(({ n, box }) => ({
        nodeId: n.id,
        factor,
        ...(items.length > 1 && box && isPositioned(n) ? { styles: shiftStyles(n, (box.x - all.x) * (factor - 1), (box.y - all.y) * (factor - 1)) } : {}),
      })),
    });
  };
  return (
    <Section title="Scale">
      <div className="op-row">
        <NumberField key={round} value={1} label="×" hint="Scale by" min={0.01} max={100} step={0.1} onCommit={scale} />
        {[0.5, 1.5, 2].map((f) => (
          <button key={f} className="op-btn outline compact" onClick={() => scale(f)}>
            {f}×
          </button>
        ))}
      </div>
      <p className="op-label" style={{ margin: 0, lineHeight: 1.5 }}>
        Text, borders, corners and spacing scale along. Dragging a handle does the same.
      </p>
    </Section>
  );
}

// ---- vector layers ------------------------------------------------------------------------------------------

const same = <T,>(values: T[]): T | null => (new Set(values).size === 1 ? values[0]! : null);

/** Colours of a drawing: they live in its markup, so plain CSS fields can't reach them. */
export function VectorSection({ nodes }: { nodes: NodeRecord[] }) {
  const paints = useMemo(() => nodes.map((n) => readSvgPaint(n.svg ?? '')), [nodes]);
  const set = (paint: SvgPaintPatch) => command({ type: 'setSvgPaint', nodeIds: nodes.map((n) => n.id), paint }).catch(() => {});
  const strokes = paints.map((p) => p.stroke ?? undefined);
  const edit = commandById('edit-points')!;
  return (
    <Section title="Vector">
      {nodes.length === 1 && (
        <button className="op-btn outline" title="Enter, or double-click the drawing" onClick={() => runCommand(edit)}>
          <VectorSquare size={13} />
          Edit points
        </button>
      )}
      <ColorInput label="Fill" value={same(paints.map((p) => p.fill ?? undefined))} onCommit={(fill) => set({ fill })} />
      <ColorInput label="Stroke" value={same(strokes)} onCommit={(stroke) => set({ stroke })} />
      {strokes.some(Boolean) && (
        <div className="op-row">
          <span className="op-label op-prop-label">Width</span>
          <NumberField value={same(paints.map((p) => p.strokeWidth))} hint="Stroke width" min={0} max={1000} step={0.5} onCommit={(strokeWidth) => void set({ strokeWidth })} />
        </div>
      )}
    </Section>
  );
}

// ---- layout guides ------------------------------------------------------------------------------------------

const GUIDE_TYPES = [
  { value: 'columns' as const, label: 'Columns' },
  { value: 'rows' as const, label: 'Rows' },
  { value: 'grid' as const, label: 'Grid' },
];
const NEW_GUIDE: Record<LayoutGuide['type'], LayoutGuide> = {
  columns: { type: 'columns', count: 12, gutter: 20, margin: 40 },
  rows: { type: 'rows', count: 6, gutter: 20, margin: 40 },
  grid: { type: 'grid', size: 8 },
};
const MAX_GUIDES = 8;

/** Columns, rows and grids drawn over a frame. Layers snap to them; exports leave them out. */
export function LayoutGuidesSection({ nodes }: { nodes: NodeRecord[] }) {
  const shown = useView((v) => v.layoutGuides);
  const mixed = new Set(nodes.map((n) => JSON.stringify(n.layoutGuides ?? []))).size > 1;
  const guides = mixed ? [] : (nodes[0]!.layoutGuides ?? []);
  const set = (next: LayoutGuide[]) => void command({ type: 'setLayoutGuides', nodeIds: nodes.map((n) => n.id), guides: next.length ? next : null });
  const change = (i: number, next: LayoutGuide) => set(guides.map((g, k) => (k === i ? next : g)));
  return (
    <Section
      title="Layout guides"
      right={
        <button
          className="op-icon-btn small"
          title="Add a layout guide"
          aria-label="Add a layout guide"
          disabled={guides.length >= MAX_GUIDES}
          onClick={() => {
            if (!shown) setPrefs({ layoutGuides: true });
            set([...guides, NEW_GUIDE[guides.some((g) => g.type === 'columns') ? 'rows' : 'columns']]);
          }}
        >
          <Plus size={13} />
        </button>
      }
    >
      {mixed && (
        <p className="op-label" style={{ margin: 0 }}>
          These frames have different guides. Adding one replaces them.
        </p>
      )}
      {guides.map((g, i) => (
        <div key={i} className="op-layout-guide">
          <Select value={g.type} options={GUIDE_TYPES} aria-label="Kind of guide" onChange={(type) => change(i, NEW_GUIDE[type])} />
          <button className="op-icon-btn small" title="Remove" aria-label="Remove this guide" onClick={() => set(guides.filter((_, k) => k !== i))}>
            <X size={13} />
          </button>
          <div className="op-grid-3">
            {g.type === 'grid' ? (
              <NumberField value={g.size} label="#" hint="Size of a square" min={1} max={1000} onCommit={(size) => change(i, { ...g, size })} />
            ) : (
              <>
                <NumberField value={g.count} label="#" hint={g.type === 'columns' ? 'Columns' : 'Rows'} min={1} max={100} onCommit={(count) => change(i, { ...g, count: Math.round(count) })} />
                <NumberField value={g.gutter} label="G" hint="Gutter: space between them" min={0} max={1000} onCommit={(gutter) => change(i, { ...g, gutter })} />
                <NumberField value={g.margin} label="M" hint="Margin: space at both ends" min={0} max={5000} onCommit={(margin) => change(i, { ...g, margin })} />
              </>
            )}
          </div>
        </div>
      ))}
    </Section>
  );
}

// ---- frame sizes --------------------------------------------------------------------------------------------

const PRESETS: Array<{ group: string; sizes: Array<[name: string, width: number, height: number]> }> = [
  {
    group: 'Phone',
    sizes: [
      ['iPhone 17', 402, 874],
      ['iPhone 17 Pro Max', 440, 956],
      ['iPhone Air', 420, 912],
      ['Android compact', 412, 917],
      ['Small phone', 360, 640],
    ],
  },
  {
    group: 'Tablet',
    sizes: [
      ['iPad mini', 744, 1133],
      ['iPad Pro 11"', 834, 1210],
      ['iPad Pro 13"', 1032, 1376],
    ],
  },
  {
    group: 'Desktop',
    sizes: [
      ['Desktop', 1440, 1024],
      ['MacBook Air', 1280, 832],
      ['Laptop', 1366, 768],
      ['Full HD', 1920, 1080],
    ],
  },
  {
    group: 'Print and slides',
    sizes: [
      ['A4', 595, 842],
      ['Letter', 612, 792],
      ['Slide 16:9', 1920, 1080],
      ['Slide 4:3', 1024, 768],
    ],
  },
  {
    group: 'Social',
    sizes: [
      ['Post', 1080, 1350],
      ['Square post', 1080, 1080],
      ['Story', 1080, 1920],
      ['Link preview', 1200, 630],
    ],
  },
];

async function addArtboard(name: string, width: number, height: number) {
  const { doc, pageId } = useEditor.getState();
  if (!doc || !pageId) return;
  const cam = camera();
  const view = viewportRect();
  const box = (r: Rect) => ({ minX: r.x, minY: r.y, maxX: r.x + r.width, maxY: r.y + r.height });
  const spot = findFreeSpot(
    artboards().map((a) => box(a.box)),
    width,
    height,
    { viewport: box({ x: -cam.x / cam.zoom, y: -cam.y / cam.zoom, width: view.width / cam.zoom, height: view.height / cam.zoom }) }
  );
  setState({ tool: 'select' });
  const r = await command<{ ids: string[] }>({
    type: 'createNodes',
    parentId: doc.pages[pageId]!.rootId,
    nodes: [{ component: 'Frame', label: name, styles: { left: px(spot.x), top: px(spot.y), width: px(width), height: px(height), display: FREEFORM_DISPLAY, overflow: 'clip', backgroundColor: '#FFFFFF' } }],
  });
  const id = r.ids[0];
  if (!id) return;
  setState({ selection: [id] });
  requestAnimationFrame(() => reveal([id]));
}

/** Shown while the Frame tool is on: a click adds an artboard of that size. */
export function FramePresets() {
  return (
    <div>
      <div className="op-section" style={{ paddingBottom: 8 }}>
        <div style={{ fontWeight: 600 }}>New frame</div>
        <div className="op-label">Draw one on the canvas, or pick a size.</div>
      </div>
      {PRESETS.map((p) => (
        <Section key={p.group} title={p.group}>
          <div>
            {p.sizes.map(([name, w, h]) => (
              <button key={name} className="op-preset" onClick={() => void addArtboard(name, w, h)}>
                <span className="op-truncate">{name}</span>
                <span className="op-label">
                  {w} × {h}
                </span>
              </button>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

const SIZES = PRESETS.flatMap((p) => p.sizes.map(([name, w, h]) => ({ value: `${w}x${h}`, label: `${name} (${w} × ${h})` })))
  // Two names for one size (Full HD, a 16:9 slide): the first stands for both.
  .filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i);

/** Gives an artboard one of the known sizes. */
export function PresetSelect({ node }: { node: NodeRecord }) {
  const value = `${pxValue(node.styles.width) ?? ''}x${pxValue(node.styles.height) ?? ''}`;
  return (
    <Select
      value={value}
      options={SIZES}
      placeholder="Custom size"
      aria-label="Size preset"
      onChange={(v) => {
        const [w, h] = v.split('x').map(Number);
        apply([node], { width: px(w!), height: px(h!) });
      }}
    />
  );
}
