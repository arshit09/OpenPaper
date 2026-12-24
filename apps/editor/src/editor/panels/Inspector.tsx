import { useEffect, useMemo, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignJustify,
  ALargeSmall,
  Gauge,
  List,
  ListOrdered,
  Repeat,
  RotateCcw,
  ArrowDown,
  ArrowRight,
  Contrast,
  Move,
  MoveHorizontal,
  MoveVertical,
  RotateCw,
  Square,
  SquareDashed,
  SquareRoundCorner,
  UnfoldHorizontal,
  UnfoldVertical,
  WrapText,
} from 'lucide-react';
import {
  animationNames,
  displayName,
  FREEFORM_DISPLAY,
  listKind,
  parentKindOf,
  parseInlineStyle,
  renameAnimationValue,
  styleMapToCss,
  type NodeRecord,
  type PaperDocument,
  type StyleInput,
  type TextList,
} from '@openpaper/core';
import { replayAnimations, useEditor } from '../../state/store.ts';
import { layoutBox } from '../canvas/geometry.ts';
import { ShaderInspector } from '../shaders/ShaderInspector.tsx';
import { client, command } from '../../sync/session.ts';
import { ColorSwatch } from '../../ui/ColorSwatch.tsx';
import { bindingLabel } from '../hotkeys.ts';
import { MAC } from '../shortcuts.ts';
import { Select } from '../../ui/Select.tsx';
import { toggleTextList } from '../actions.ts';
import { componentKind } from '../component-actions.ts';
import { ComponentSection } from './ComponentSection.tsx';
import { ArrangeRow, CombineRow, FramePresets, LayoutGuidesSection, PresetSelect, ScaleSection, VectorSection } from './DesignSections.tsx';
import { apply, ColorField, common, Section, Segmented, StyleField, toHex } from './fields.tsx';

/** The untruncated name for tooltips (text layers are named after their first 20 characters). */
export function fullName(node: NodeRecord): string {
  const text = node.component === 'Text' && !node.labelIsModified ? node.textValue?.replace(/\s+/g, ' ').trim() : '';
  return text || displayName(node);
}

/** The kind of list the selected texts are, when they are all the same. */
function listOf(nodes: NodeRecord[]): TextList | null {
  const kinds = new Set(nodes.filter((n) => n.component === 'Text').map(listKind));
  return kinds.size === 1 ? [...kinds][0]! : null;
}

function kindName(doc: PaperDocument, node: NodeRecord): string {
  const kind = componentKind(doc, node);
  return node.isSection ? 'Section' : kind === 'component' ? 'Component' : kind === 'instance' ? 'Instance' : node.component;
}

function useSelectedNodes(): NodeRecord[] {
  const doc = useEditor((s) => s.doc);
  const selection = useEditor((s) => s.selection);
  return useMemo(() => (doc ? selection.map((id) => doc.nodes[id]).filter((n): n is NodeRecord => !!n) : []), [doc, selection]);
}

/** One press of an arrow key, by the unit the value is in. */
const LINE_STEP = { px: 1, '%': 1, '': 0.05, em: 0.05 };
const LETTER_STEP = { px: 0.1, '%': 1, '': 0.01, em: 0.01 };

type SizeMode = 'fixed' | 'hug' | 'fill';

const SIZE_MODES: { value: SizeMode; label: string }[] = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'hug', label: 'Hug' },
  { value: 'fill', label: 'Fill' },
];
function sizeMode(v: string | undefined, flexGrow: string | undefined, axisIsMain: boolean): SizeMode {
  if (v === 'fit-content' || v === 'max-content' || v === 'auto' || (!v && !(axisIsMain && flexGrow))) return 'hug';
  if (v === '100%' || v === 'stretch' || (axisIsMain && flexGrow && flexGrow !== '0')) return 'fill';
  return 'fixed';
}

function SizeRow({ nodes, prop }: { nodes: NodeRecord[]; prop: 'width' | 'height' }) {
  const doc = useEditor((s) => s.doc);
  const first = nodes[0]!;
  const parent = first.parentId ? doc?.nodes[first.parentId] : undefined;
  const parentDir = parent?.styles.flexDirection ?? 'row';
  const parentFlex = String(parent?.styles.display ?? '').includes('flex');
  const isMain = parentFlex && (prop === 'width' ? parentDir.startsWith('row') : parentDir.startsWith('column'));
  const mode = sizeMode(first.styles[prop], first.styles.flexGrow, isMain);
  const measure = (id: string) => {
    const box = layoutBox(id);
    return box ? Math.round(box[prop]) : undefined;
  };
  const measured = measure(first.id) ?? 100;
  const setMode = (m: SizeMode) => {
    if (m === 'fixed') apply(nodes, { [prop]: `${measured}px`, ...(isMain ? { flexGrow: null } : {}) });
    else if (m === 'hug') apply(nodes, { [prop]: 'fit-content', ...(isMain ? { flexGrow: null } : {}) });
    else apply(nodes, isMain ? { flexGrow: '1', flexBasis: '0px', [prop]: null } : { [prop]: '100%' });
  };
  return (
    <div className="op-row">
      <StyleField nodes={nodes} prop={prop} label={prop === 'width' ? 'W' : 'H'} hint={prop === 'width' ? 'Width' : 'Height'} placeholder={`${measured}`} min={0} measure={measure} />
      <Select style={{ width: 70, flex: 'none' }} value={mode} options={SIZE_MODES} onChange={setMode} />
    </div>
  );
}

const SHADOWS: Record<string, string | null> = {
  None: null,
  Small: '0px 1px 2px rgba(0, 0, 0, 0.08), 0px 1px 3px rgba(0, 0, 0, 0.06)',
  Medium: '0px 4px 12px rgba(0, 0, 0, 0.10)',
  Large: '0px 12px 32px rgba(0, 0, 0, 0.14)',
};

const SHADOW_OPTIONS = [...Object.keys(SHADOWS), 'Custom'].map((k) => ({ value: k, label: k }));
const WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900'].map((w) => ({ value: w, label: w }));
const ALIGN_ITEMS = [
  { value: '', label: 'Align: stretch' },
  { value: 'flex-start', label: 'Align: start' },
  { value: 'center', label: 'Align: center' },
  { value: 'flex-end', label: 'Align: end' },
  { value: 'baseline', label: 'Align: baseline' },
];
const JUSTIFY_CONTENT = [
  { value: '', label: 'Justify: start' },
  { value: 'center', label: 'Justify: center' },
  { value: 'flex-end', label: 'Justify: end' },
  { value: 'space-between', label: 'Space between' },
  { value: 'space-around', label: 'Space around' },
];
const BACKGROUND_SIZES = [
  { value: 'cover', label: 'Fill (cover)' },
  { value: 'contain', label: 'Fit (contain)' },
  { value: '100% 100%', label: 'Stretch' },
  { value: 'auto', label: 'Original size' },
];
const TEXT_TRANSFORMS = [
  { value: '', label: 'Aa' },
  { value: 'uppercase', label: 'AA' },
  { value: 'lowercase', label: 'aa' },
  { value: 'capitalize', label: 'Aa Bb' },
];

let fontListPromise: Promise<string[]> | null = null;
function useFontList(): string[] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    fontListPromise ??= client.request<string[]>('fonts.list').catch(() => []);
    void fontListPromise.then(setList);
  }, []);
  return list;
}

/** Default timing when a layer starts playing keyframes from the picker. */
const DEFAULT_ANIMATION = '600ms cubic-bezier(0.2, 0.8, 0.2, 1) both';

/** Motion: the CSS animation a layer plays and, for Video and Lottie layers, how they play. */
function MotionSection({ nodes }: { nodes: NodeRecord[] }) {
  const keyframes = useEditor((s) => s.doc?.keyframes ?? []);
  const animation = common(nodes, 'animation');
  const media = nodes.every((n) => n.component === 'Video' || n.component === 'Lottie');
  if (!keyframes.length && !animation && !media) return null;
  const playing = animation ? animationNames('animation', animation)[0] : undefined;
  const pick = (name: string) => {
    if (!name) return apply(nodes, { animation: null });
    // Keep each layer's timing; only the keyframes change.
    for (const n of nodes) {
      const current = n.styles.animation;
      const from = current ? animationNames('animation', current)[0] : undefined;
      const next = current && from ? renameAnimationValue('animation', current, new Map([[from, name]])) : `${name} ${DEFAULT_ANIMATION}`;
      apply([n], { animation: next });
    }
  };
  const loop = nodes.every((n) => n.attrs?.loop !== 'false');
  const speeds = new Set(nodes.map((n) => n.attrs?.speed ?? '1'));
  const speed = speeds.size === 1 ? [...speeds][0]! : null;
  return (
    <Section
      title="Motion"
      right={
        <button className="op-icon-btn" title="Replay animations (Alt+Shift+P)" onClick={replayAnimations}>
          <RotateCcw size={13} />
        </button>
      }
    >
      {keyframes.length > 0 && (
        <div className="op-row">
          <span className="op-label op-prop-label">Animation</span>
          <Select
            value={animation === null ? '' : (playing ?? '')}
            placeholder={animation === null ? 'Mixed' : 'None'}
            options={[{ value: '', label: 'None' }, ...keyframes.map((k) => ({ value: k.name, label: k.name }))]}
            onChange={pick}
          />
        </div>
      )}
      <StyleField nodes={nodes} prop="animation" hint="CSS animation (name, duration, easing, delay, repeat)" placeholder="none" text />
      {media && (
        <div className="op-grid-2">
          <label className="op-row" title="Loop">
            <Repeat size={12} />
            <input type="checkbox" checked={loop} onChange={(e) => void command({ type: 'setPlayback', nodeIds: nodes.map((n) => n.id), loop: e.currentTarget.checked })} />
            <span className="op-label">Loop</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <span className="op-field-icon" title="Speed">
              <Gauge size={12} />
            </span>
            <input
              className="op-input"
              key={speed ?? 'mixed'}
              defaultValue={speed ?? ''}
              placeholder={speed === null ? 'Mixed' : '1'}
              onBlur={(e) => {
                const v = Number(e.currentTarget.value);
                if (Number.isFinite(v) && v > 0 && String(v) !== speed) void command({ type: 'setPlayback', nodeIds: nodes.map((n) => n.id), speed: v });
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </label>
        </div>
      )}
    </Section>
  );
}

function CssEditor({ nodes }: { nodes: NodeRecord[] }) {
  const node = nodes[0]!;
  const css = styleMapToCss(node.styles, '\n');
  const [draft, setDraft] = useState(css);
  useEffect(() => setDraft(css), [css]);
  return (
    <textarea
      className="op-input op-code"
      style={{ minHeight: 140, fontSize: 11 }}
      spellCheck={false}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft === css) return;
        const next = parseInlineStyle(draft.replace(/\n/g, ' '));
        const patch: StyleInput = {};
        for (const k of Object.keys(node.styles)) if (!(k in next)) patch[k] = null;
        Object.assign(patch, next);
        apply([node], patch);
      }}
    />
  );
}

function PageSettings() {
  const doc = useEditor((s) => s.doc)!;
  const pageId = useEditor((s) => s.pageId);
  const page = pageId ? doc.pages[pageId] : undefined;
  if (!page) return null;
  return (
    <Section title="Page">
      <div className="op-row">
        <span className="op-label op-prop-label">
          Canvas
        </span>
        <ColorSwatch
          hex={toHex(page.canvasColor ?? '#eeeeee')}
          color={page.canvasColor ?? 'var(--op-canvas)'}
          title="Canvas colour"
          onCommit={(hex) => command({ type: 'updatePage', pageId: page.id, canvasColor: hex })}
        />
        <button className="op-btn" onClick={() => void command({ type: 'updatePage', pageId: page.id, canvasColor: null })}>
          Reset
        </button>
      </div>
      <p className="op-label" style={{ margin: 0, lineHeight: 1.5 }}>
        Select a layer to edit its styles. Press F to draw a frame, T for text, P to sketch. Right-click the canvas for more, or press {bindingLabel('Mod+P', MAC)} to find any action.
      </p>
    </Section>
  );
}

export function Inspector() {
  const nodes = useSelectedNodes();
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const fonts = useFontList();
  if (!doc) return null;
  if (tool === 'frame') return <FramePresets />;
  if (!nodes.length) return <PageSettings />;
  const first = nodes[0]!;
  const parent = first.parentId ? doc.nodes[first.parentId] : undefined;
  const pk = parentKindOf(parent);
  const positioned = pk === 'root' || pk === 'freeform' || first.styles.position === 'absolute';
  // Sections hold artboards rather than lay them out.
  const allFrames = nodes.every((n) => n.component === 'Frame' && !n.isSection);
  const allSameShader = first.component.startsWith('Shader') && nodes.every((n) => n.component === first.component);
  const allVectors = nodes.every((n) => n.component === 'SVG');
  const isArtboard = nodes.length === 1 && pk === 'root' && first.component === 'Frame' && !first.isSection;
  const anyText = nodes.some((n) => n.component === 'Text');
  const display = common(nodes, 'display');
  const dir = common(nodes, 'flexDirection');
  const wrap = common(nodes, 'flexWrap');
  const layout: 'free' | 'column' | 'row' | 'wrap' | null =
    display === null ? null : display === FREEFORM_DISPLAY ? 'free' : String(display ?? '').includes('flex') ? (wrap === 'wrap' ? 'wrap' : String(dir ?? 'row').startsWith('column') ? 'column' : 'row') : null;

  return (
    <div>
      <div className="op-section" style={{ paddingBottom: 8 }}>
        <div className="op-truncate" style={{ fontWeight: 600 }} title={nodes.length === 1 ? fullName(first) : undefined}>
          {nodes.length === 1 ? displayName(first) : `${nodes.length} layers`}
        </div>
        <div className="op-label op-truncate">{nodes.length === 1 ? kindName(doc, first) : 'Mixed selection'}</div>
        <ArrangeRow nodes={nodes} />
        <CombineRow nodes={nodes} />
      </div>

      {tool === 'scale' && <ScaleSection nodes={nodes} />}

      <ComponentSection nodes={nodes} />

      <Section title={positioned ? 'Position & size' : 'Size'}>
        {positioned && (
          <div className="op-grid-2">
            <StyleField nodes={nodes} prop="left" label="X" hint="X position" />
            <StyleField nodes={nodes} prop="top" label="Y" hint="Y position" />
          </div>
        )}
        <SizeRow nodes={nodes} prop="width" />
        <SizeRow nodes={nodes} prop="height" />
        {isArtboard && <PresetSelect node={first} />}
        <div className="op-grid-2">
          <StyleField nodes={nodes} prop="rotate" label={<RotateCw size={12} />} hint="Rotation" placeholder="0deg" unit="deg" />
          <StyleField nodes={nodes} prop="zIndex" label="Z" hint="Z-index" placeholder="auto" unit="" />
        </div>
      </Section>

      {allSameShader && <ShaderInspector nodes={nodes} />}

      {allFrames && (
        <Section
          title="Layout"
          right={
            <Segmented
              value={layout}
              options={[
                { id: 'free', icon: <Move size={13} />, label: 'Freeform (absolute children)' },
                { id: 'column', icon: <ArrowDown size={13} />, label: 'Column' },
                { id: 'row', icon: <ArrowRight size={13} />, label: 'Row' },
                { id: 'wrap', icon: <WrapText size={13} />, label: 'Wrap' },
              ]}
              onChange={(v) =>
                apply(
                  nodes,
                  v === 'free'
                    ? { display: FREEFORM_DISPLAY, flexDirection: null, flexWrap: null, gap: null, alignItems: null, justifyContent: null }
                    : { display: 'flex', flexDirection: v === 'column' ? 'column' : 'row', flexWrap: v === 'wrap' ? 'wrap' : null }
                )
              }
            />
          }
        >
          {layout && layout !== 'free' && (
            <>
              <div className="op-grid-2">
                <StyleField
                  nodes={nodes}
                  prop="gap"
                  label={layout === 'column' ? <UnfoldVertical size={12} /> : <UnfoldHorizontal size={12} />}
                  hint="Gap"
                  placeholder="0"
                  min={0}
                />
                <StyleField nodes={nodes} prop="padding" label={<SquareDashed size={12} />} hint="Padding" placeholder="0" min={0} />
              </div>
              <div className="op-grid-2">
                <Select value={common(nodes, 'alignItems') ?? ''} options={ALIGN_ITEMS} onChange={(v) => apply(nodes, { alignItems: v || null })} />
                <Select value={common(nodes, 'justifyContent') ?? ''} options={JUSTIFY_CONTENT} onChange={(v) => apply(nodes, { justifyContent: v || null })} />
              </div>
            </>
          )}
          {layout !== 'column' && layout !== 'row' && layout !== 'wrap' && (
            <StyleField nodes={nodes} prop="padding" label={<SquareDashed size={12} />} hint="Padding" placeholder="0" min={0} />
          )}
          <label className="op-row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={common(nodes, 'overflow') === 'clip'} onChange={(e) => apply(nodes, { overflow: e.target.checked ? 'clip' : null })} />
            Clip content
          </label>
        </Section>
      )}

      {allFrames && <LayoutGuidesSection nodes={nodes} />}
      {allVectors && <VectorSection nodes={nodes} />}

      <Section title="Appearance">
        {/* A vector layer's colours are in its drawing; its background is what's behind it. */}
        {(!allVectors || common(nodes, 'backgroundColor') !== undefined) && <ColorField nodes={nodes} prop="backgroundColor" label={allVectors ? 'Behind' : 'Fill'} />}
        {common(nodes, 'backgroundImage') && (
          <div className="op-row">
            <span className="op-label op-prop-label">
              Image
            </span>
            <Select value={common(nodes, 'backgroundSize') ?? 'cover'} options={BACKGROUND_SIZES} onChange={(v) => apply(nodes, { backgroundSize: v })} />
            <button className="op-btn" onClick={() => apply(nodes, { backgroundImage: null, backgroundSize: null, backgroundPosition: null, backgroundRepeat: null })}>
              Remove
            </button>
          </div>
        )}
        <div className="op-grid-2">
          <StyleField nodes={nodes} prop="opacity" label={<Contrast size={12} />} hint="Opacity" placeholder="1" unit="" step={0.01} min={0} max={1} initial={1} />
          <StyleField nodes={nodes} prop="borderRadius" label={<SquareRoundCorner size={12} />} hint="Corner radius" placeholder="0" min={0} />
        </div>
        <StyleField nodes={nodes} prop="border" label={<Square size={12} />} hint="Border" placeholder="1px solid #E5E5E5" text />
        <div className="op-row">
          <span className="op-label op-prop-label">
            Shadow
          </span>
          <Select
            value={Object.entries(SHADOWS).find(([, v]) => v === (common(nodes, 'boxShadow') ?? null))?.[0] ?? 'Custom'}
            options={SHADOW_OPTIONS}
            onChange={(v) => v !== 'Custom' && apply(nodes, { boxShadow: SHADOWS[v] ?? null })}
          />
        </div>
      </Section>

      {anyText && (
        <Section title="Typography">
          <label className="op-row">
            <input
              className="op-input"
              list="op-font-families"
              defaultValue={common(nodes, 'fontFamily') ?? ''}
              key={common(nodes, 'fontFamily') ?? 'mixed'}
              placeholder="Font family"
              onBlur={(e) => e.currentTarget.value.trim() && apply(nodes, { fontFamily: e.currentTarget.value.trim() })}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            <datalist id="op-font-families">
              {['system-ui, sans-serif', ...fonts].map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
          <div className="op-grid-2">
            <StyleField nodes={nodes} prop="fontSize" label={<ALargeSmall size={13} />} hint="Font size" placeholder="16px" min={1} initial={16} />
            <Select value={common(nodes, 'fontWeight') ?? '400'} options={WEIGHTS} onChange={(v) => apply(nodes, { fontWeight: v })} />
          </div>
          <div className="op-grid-2">
            <StyleField nodes={nodes} prop="lineHeight" label={<MoveVertical size={12} />} hint="Line height" placeholder="normal" unit="" step={LINE_STEP} min={0} initial={1.2} />
            <StyleField nodes={nodes} prop="letterSpacing" label={<MoveHorizontal size={12} />} hint="Letter spacing" placeholder="0em" unit="em" step={LETTER_STEP} />
          </div>
          <ColorField nodes={nodes} prop="color" label="Color" />
          <div className="op-row">
            <Segmented
              value={(common(nodes, 'textAlign') ?? 'left') as 'left'}
              options={[
                { id: 'left', icon: <AlignLeft size={13} />, label: 'Left' },
                { id: 'center', icon: <AlignCenter size={13} />, label: 'Center' },
                { id: 'right', icon: <AlignRight size={13} />, label: 'Right' },
                { id: 'justify', icon: <AlignJustify size={13} />, label: 'Justify' },
              ]}
              onChange={(v) => apply(nodes, { textAlign: v === 'left' ? null : v })}
            />
            <Segmented
              value={listOf(nodes)}
              options={[
                { id: 'bullet', icon: <List size={13} />, label: 'Bulleted list' },
                { id: 'number', icon: <ListOrdered size={13} />, label: 'Numbered list' },
              ]}
              onChange={toggleTextList}
            />
          </div>
          <div className="op-row">
            <Select value={common(nodes, 'textTransform') ?? ''} options={TEXT_TRANSFORMS} onChange={(v) => apply(nodes, { textTransform: v || null })} />
          </div>
        </Section>
      )}

      <MotionSection nodes={nodes} />

      {nodes.length === 1 && (
        <Section title="CSS">
          <CssEditor nodes={nodes} />
        </Section>
      )}
    </div>
  );
}
