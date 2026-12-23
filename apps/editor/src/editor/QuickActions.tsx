import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { FileText, Frame, Layers, Search } from 'lucide-react';
import { displayName } from '@openpaper/core';
import { getState, setState, showPage } from '../state/store.ts';
import { zoomToFit } from './canvas/Canvas.tsx';
import { commands, runCommand } from './commands.ts';
import { setView, useView } from './view-prefs.ts';

interface Entry {
  id: string;
  label: string;
  /** Where it belongs: a section of the shortcuts, or what kind of place it goes to. */
  note: string;
  keys?: string;
  icon?: typeof Frame;
  run: () => void;
}

/** Ids of what was run last, newest first (this visit only). */
let recent: string[] = [];
const MAX_SHOWN = 60;

/** Pages, artboards and named layers to go to. */
function places(): Entry[] {
  const s = getState();
  const doc = s.doc;
  if (!doc) return [];
  const out: Entry[] = [];
  const goTo = (pageId: string, id?: string) => () => {
    showPage(pageId);
    setState({ selection: id ? [id] : [] });
    // The page's layers are on screen a frame later.
    requestAnimationFrame(() => requestAnimationFrame(() => zoomToFit(id ? [id] : undefined)));
  };
  for (const item of doc.pageList) {
    const page = item.type === 'page' ? doc.pages[item.id] : undefined;
    if (!page) continue;
    out.push({ id: `page:${page.id}`, label: page.name, note: 'Page', icon: FileText, run: goTo(page.id) });
    const walk = (id: string, depth: number) => {
      const n = doc.nodes[id];
      if (!n) return;
      // Below the artboards only layers somebody named: every "Frame" and "Text" would bury them.
      if (!depth || n.labelIsModified) out.push({ id: `layer:${id}`, label: displayName(n), note: depth ? `Layer on ${page.name}` : `Artboard on ${page.name}`, icon: depth ? Layers : Frame, run: goTo(page.id, id) });
      n.children.forEach((c) => walk(c, depth + 1));
    };
    doc.nodes[page.rootId]?.children.forEach((id) => walk(id, 0));
  }
  return out;
}

/** How well a label answers the query: every word has to be in it (0: not at all). */
function score(label: string, words: string[]): number {
  const text = label.toLowerCase();
  let total = 1;
  for (const w of words) {
    const i = text.indexOf(w);
    if (i < 0) return 0;
    total += i === 0 ? 4 : /[^\p{L}\p{N}]/u.test(text[i - 1]!) ? 2 : 0.5;
  }
  return total + 1 / text.length;
}

/** Mod+P: type a few letters of any command, page, artboard or layer and press Enter. */
export function QuickActions() {
  const open = useView((v) => v.palette);
  return open ? <Palette /> : null;
}

function Palette() {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => setView({ palette: false });

  const all = useMemo<Entry[]>(() => {
    const s = getState();
    const list = commands()
      .filter((c) => c.id !== 'quick-actions' && c.enabled(s) && !(c.changes && s.preview))
      .map((c) => ({ id: c.id, label: c.label, note: c.group, keys: c.keys, run: () => runCommand(c) }));
    return [...list, ...places()];
  }, []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = useMemo(() => {
    const order = (e: Entry) => (recent.includes(e.id) ? recent.length - recent.indexOf(e.id) : 0);
    if (!words.length) return [...all].filter((e) => !e.id.startsWith('layer:')).sort((a, b) => order(b) - order(a)).slice(0, MAX_SHOWN);
    return all
      .map((e) => ({ e, s: score(e.label, words) || score(`${e.label} ${e.note}`, words) / 4 }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s + order(b.e) / 100 - (a.s + order(a.e) / 100))
      .slice(0, MAX_SHOWN)
      .map((x) => x.e);
  }, [all, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (e: Entry | undefined) => {
    if (!e) return;
    recent = [e.id, ...recent.filter((id) => id !== e.id)].slice(0, 6);
    // Closed first: commands look at what has focus and which dialogs are open.
    flushSync(close);
    e.run();
  };

  useEffect(() => {
    listRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [active, shown]);

  return (
    <div className="op-dialog-backdrop op-palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="op-dialog op-palette" role="dialog" aria-modal="true" aria-label="Quick actions">
        <label className="op-palette-search">
          <Search size={15} />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="op-palette-list"
            aria-activedescendant={shown[active] ? `op-palette-${active}` : undefined}
            placeholder="Search commands, pages, artboards and layers"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setActive((i) => Math.min(shown.length - 1, i + 1));
              else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
              else if (e.key === 'Enter') run(shown[active]);
              else if (e.key === 'Escape' || (e.key.toLowerCase() === 'p' && (e.ctrlKey || e.metaKey))) close();
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
        </label>
        <div id="op-palette-list" ref={listRef} role="listbox" aria-label="Commands" className="op-palette-list op-scroll">
          {shown.map((e, i) => (
            <div
              key={e.id}
              id={`op-palette-${i}`}
              role="option"
              aria-selected={i === active}
              data-active={i === active || undefined}
              className="op-palette-item"
              onPointerMove={() => active !== i && setActive(i)}
              onClick={() => run(e)}
            >
              {e.icon && <e.icon size={13} />}
              <span className="op-truncate">{e.label}</span>
              <span className="note">{!words.length && recent.includes(e.id) ? 'Recent' : e.note}</span>
              {e.keys && <kbd>{e.keys}</kbd>}
            </div>
          ))}
          {!shown.length && <div className="op-empty">Nothing matches “{query}”.</div>}
        </div>
      </div>
    </div>
  );
}

