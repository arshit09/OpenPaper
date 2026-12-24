import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Component as ComponentIcon, Search } from 'lucide-react';
import { BASE_CSS, displayName, isPlacement, readerOf, renderNodeHtml, tokenVars, type NodeRecord, type PaperDocument } from '@openpaper/core';
import { useEditor, setState, getState } from '../../state/store.ts';
import { renderContext } from '../canvas/render-context.ts';
import { layoutBox } from '../canvas/geometry.ts';
import { COMPONENT_DRAG, componentList, placeInstance } from '../component-actions.ts';
import { bindingLabel } from '../hotkeys.ts';
import { MAC } from '../shortcuts.ts';
import { setView } from '../view-prefs.ts';

/** Previews stand still, and don't run what is embedded. */
const PREVIEW_CSS = `${BASE_CSS}
:host { position: relative; display: block; overflow: hidden; }
* { animation: none !important; pointer-events: none !important; }
#stage { position: absolute; left: 50%; top: 50%; width: max-content; transform-origin: 0 0; }`;

const PADDING = 10;

/** A component drawn small, the way the canvas draws it. */
const Preview = memo(function Preview({ doc, node }: { doc: PaperDocument; node: NodeRecord }) {
  const host = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  // Long lists only draw what is scrolled to.
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '200px' });
    watch.observe(host.current!);
    return () => watch.disconnect();
  }, []);
  const html = useMemo(() => {
    if (!seen) return '';
    const styles = Object.fromEntries(Object.entries(node.styles).filter(([k]) => !isPlacement(k)));
    // Sizes that depend on the frame it is in are the ones it has there.
    const box = layoutBox(node.id);
    for (const k of ['width', 'height'] as const) if (box && (styles[k] === undefined || /%|stretch|fill/.test(styles[k]!))) styles[k] = `${box[k]}px`;
    const alone = { ...node, parentId: null, isVisible: true, styles };
    const vars = Object.entries(tokenVars(doc.tokens)).map(([k, v]) => `${k}:${v}`).join(';');
    return `<div id="stage" style="${vars.replace(/"/g, "'")}">${renderNodeHtml(readerOf(doc), alone, renderContext).replace(/<iframe\b[^>]*><\/iframe>/g, '')}</div>`;
  }, [seen, doc, node]);
  useEffect(() => {
    const el = host.current!;
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    if (!html) return;
    root.innerHTML = `<style>${PREVIEW_CSS}</style>${html}`;
    const stage = root.getElementById('stage')!;
    const fit = () => {
      const [w, h] = [stage.offsetWidth, stage.offsetHeight];
      if (!w || !h) return;
      const scale = Math.min(1, (el.clientWidth - PADDING * 2) / w, (el.clientHeight - PADDING * 2) / h);
      stage.style.transform = `scale(${scale}) translate(-50%, -50%)`;
    };
    fit();
    // Fonts and images change its size as they arrive.
    const watch = new ResizeObserver(fit);
    watch.observe(stage);
    watch.observe(el);
    return () => watch.disconnect();
  }, [html]);
  return <div ref={host} className="op-component-preview" />;
});

/** The components of the file, to click or drag onto the canvas. */
export function ComponentsPanel() {
  const doc = useDeferredValue(useEditor((s) => s.doc)!);
  const selection = useEditor((s) => s.selection);
  const [query, setQuery] = useState('');
  const all = useMemo(() => componentList(doc), [doc]);
  const words = query.trim().toLowerCase();
  const shown = words ? all.filter((n) => displayName(n).toLowerCase().includes(words)) : all;

  if (!all.length) {
    return (
      <div className="op-empty" style={{ lineHeight: 1.5 }}>
        <ComponentIcon size={18} style={{ opacity: 0.6, marginBottom: 8 }} />
        <div>
          Select a frame and press {bindingLabel('Mod+Alt+K', MAC)} to make it a component. Copies of it change when it does.
        </div>
      </div>
    );
  }
  return (
    <div className="op-scroll" style={{ flex: 1, padding: '8px 10px 24px' }}>
      {all.length > 6 && (
        <label className="op-row" style={{ marginBottom: 8, position: 'relative' }}>
          <Search size={12} style={{ position: 'absolute', left: 8, color: 'var(--op-text-3)' }} />
          <input className="op-input" style={{ paddingLeft: 26 }} placeholder="Search components" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      <div className="op-component-grid">
        {shown.map((n) => {
          const name = displayName(n);
          return (
            <button
              key={n.id}
              className="op-component-tile"
              title={`${name}: drag it onto the canvas, or click to place it (in the selected frame)`}
              data-selected={selection.includes(n.id) || undefined}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(COMPONENT_DRAG, n.id);
                e.dataTransfer.effectAllowed = 'copy';
                const preview = e.currentTarget.firstElementChild!;
                e.dataTransfer.setDragImage(preview, preview.clientWidth / 2, preview.clientHeight / 2);
              }}
              onClick={() => void placeInstance(n.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!getState().selection.includes(n.id)) setState({ selection: [n.id] });
                setView({ menu: { x: e.clientX, y: e.clientY, world: null } });
              }}
            >
              <Preview doc={doc} node={n} />
              <span className="op-truncate">{name}</span>
            </button>
          );
        })}
      </div>
      {!shown.length && <div className="op-empty">No component is called “{query.trim()}”.</div>}
    </div>
  );
}
