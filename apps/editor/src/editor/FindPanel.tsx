import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { CaseSensitive, ChevronDown, ChevronUp, ListChecks, Replace, ReplaceAll, WholeWord, X } from 'lucide-react';
import { displayName, type NodeRecord, type PaperDocument } from '@openpaper/core';
import { setState, showPage, toast, useEditor } from '../state/store.ts';
import { command } from '../sync/session.ts';
import { Select } from '../ui/Select.tsx';
import { reveal } from './actions.ts';
import { countMatches, queryPattern, replaceInText } from './find-text.ts';
import { setView, useView } from './view-prefs.ts';

type Scope = 'page' | 'file';
type Kind = 'any' | 'text' | 'frame' | 'image' | 'vector';

const KINDS: Array<{ value: Kind; label: string }> = [
  { value: 'any', label: 'All layers' },
  { value: 'text', label: 'Text' },
  { value: 'frame', label: 'Frames' },
  { value: 'image', label: 'Images' },
  { value: 'vector', label: 'Vectors' },
];
const SCOPES: Array<{ value: Scope; label: string }> = [
  { value: 'page', label: 'This page' },
  { value: 'file', label: 'All pages' },
];

const isKind = (n: NodeRecord, kind: Kind) =>
  kind === 'any' ||
  (kind === 'text' && n.component === 'Text') ||
  (kind === 'frame' && n.component === 'Frame') ||
  (kind === 'vector' && n.component === 'SVG') ||
  (kind === 'image' && (n.component === 'Image' || /url\(/.test(n.styles.backgroundImage ?? '')));

interface Hit {
  id: string;
  pageId: string;
  name: string;
  /** Text around the first match, for text layers. */
  before?: string;
  match?: string;
  after?: string;
}

const MAX_SHOWN = 300;

function search(doc: PaperDocument, pageId: string | null, pattern: RegExp, scope: Scope, kind: Kind, textOnly: boolean): Hit[] {
  const hits: Hit[] = [];
  const walk = (id: string, page: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    if (isKind(n, kind)) {
      const text = n.component === 'Text' ? (n.textValue ?? '') : '';
      const found = text ? [...text.matchAll(pattern)][0] : undefined;
      if (found) {
        const from = Math.max(0, found.index - 18);
        const flat = (t: string) => t.replace(/\s+/g, ' ');
        hits.push({
          id,
          pageId: page,
          name: displayName(n),
          before: `${from ? '…' : ''}${flat(text.slice(from, found.index))}`,
          match: flat(found[0]),
          after: flat(text.slice(found.index + found[0].length, found.index + 80)),
        });
      } else if (!textOnly && countMatches(displayName(n), pattern)) hits.push({ id, pageId: page, name: displayName(n) });
    }
    n.children.forEach((c) => walk(c, page));
  };
  for (const item of doc.pageList) {
    const page = item.type === 'page' ? doc.pages[item.id] : undefined;
    if (page && (scope === 'file' || page.id === pageId)) doc.nodes[page.rootId]?.children.forEach((id) => walk(id, page.id));
  }
  return hits;
}

/** Mod+F: find layers by name or text; Mod+H: replace text in them. */
export function FindPanel() {
  const mode = useView((v) => v.find);
  return mode ? <Find mode={mode} /> : null;
}

function Find({ mode }: { mode: 'find' | 'replace' }) {
  const doc = useEditor((s) => s.doc)!;
  const pageId = useEditor((s) => s.pageId);
  const readOnly = useEditor((s) => !!s.preview);
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [scope, setScope] = useState<Scope>('page');
  const [kind, setKind] = useState<Kind>('any');
  const [current, setCurrent] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const replacing = mode === 'replace' && !readOnly;
  const close = () => setView({ find: null });

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [mode]);

  // Typing stays quick on a large file: the list follows a moment later.
  const wanted = useDeferredValue(text);
  const pattern = useMemo(() => queryPattern({ text: wanted, matchCase, wholeWord }), [wanted, matchCase, wholeWord]);
  const hits = useMemo(() => (pattern ? search(doc, pageId, pattern, scope, replacing ? 'text' : kind, replacing) : []), [doc, pageId, pattern, scope, kind, replacing]);
  const index = hits.findIndex((h) => h.id === current);

  const go = (hit: Hit | undefined) => {
    if (!hit) return;
    setCurrent(hit.id);
    showPage(hit.pageId);
    setState({ selection: [hit.id] });
    requestAnimationFrame(() => requestAnimationFrame(() => reveal([hit.id], 80)));
  };
  const step = (by: 1 | -1) => go(hits[index < 0 ? (by > 0 ? 0 : hits.length - 1) : (index + by + hits.length) % hits.length]);
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const replace = async (which: Hit[]) => {
    if (!pattern || !which.length) return;
    const items = which.flatMap((h) => {
      const r = replaceInText(doc.nodes[h.id]!, pattern, to);
      return r && !doc.nodes[h.id]!.isLocked ? [{ nodeId: h.id, text: r.text, ...(r.runs ? { runs: r.runs } : {}), count: r.count }] : [];
    });
    if (!items.length) return toast('Those layers are locked');
    const next = which.length === 1 ? hits[(index + 1) % hits.length] : undefined;
    await command({ type: 'setTexts', items: items.map(({ count: _, ...i }) => i) });
    if (next && next.id !== which[0]!.id) go(next);
    else if (which.length > 1) toast(`Replaced ${items.reduce((sum, i) => sum + i.count, 0)} in ${items.length} layer${items.length === 1 ? '' : 's'}`);
  };

  const option = (on: boolean, set: (v: boolean) => void, title: string, icon: React.ReactNode) => (
    <button className={`op-icon-btn small${on ? ' active' : ''}`} title={title} aria-pressed={on} onClick={() => set(!on)}>
      {icon}
    </button>
  );

  return (
    <div
      className="op-find"
      data-op-overlay-ui
      role="search"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
        const key = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && (key === 'f' || key === 'h')) {
          e.preventDefault();
          setView({ find: key === 'h' || e.altKey ? 'replace' : 'find' });
        }
      }}
    >
      <div className="op-row">
        <input
          ref={field}
          className="op-input"
          placeholder={replacing ? 'Find text' : 'Find layers by name or text'}
          aria-label="Find"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCurrent(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              step(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1);
            }
          }}
        />
        {option(matchCase, setMatchCase, 'Match case', <CaseSensitive size={14} />)}
        {option(wholeWord, setWholeWord, 'Whole words', <WholeWord size={14} />)}
        <button className="op-icon-btn small" title="Close (Esc)" onClick={close}>
          <X size={14} />
        </button>
      </div>
      {replacing && (
        <div className="op-row">
          <input
            className="op-input"
            placeholder="Replace with"
            aria-label="Replace with"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void replace(index < 0 ? hits.slice(0, 1) : [hits[index]!]);
            }}
          />
          <button className="op-icon-btn small" title="Replace (Enter)" disabled={!hits.length} onClick={() => void replace(index < 0 ? hits.slice(0, 1) : [hits[index]!])}>
            <Replace size={14} />
          </button>
          <button className="op-icon-btn small" title="Replace all" disabled={!hits.length} onClick={() => void replace(hits)}>
            <ReplaceAll size={14} />
          </button>
        </div>
      )}
      <div className="op-row">
        <Select value={scope} options={SCOPES} onChange={setScope} aria-label="Where" />
        {!replacing && <Select value={kind} options={KINDS} onChange={setKind} aria-label="Kind of layer" />}
      </div>
      {pattern && (
        <>
          <div className="op-row op-find-count">
            <span className="op-label" aria-live="polite">
              {!hits.length ? 'No results' : index < 0 ? `${hits.length} layer${hits.length === 1 ? '' : 's'}` : `${index + 1} of ${hits.length}`}
            </span>
            <button className="op-icon-btn small" title="Select all results on this page" disabled={!hits.some((h) => h.pageId === pageId)} onClick={() => setState({ selection: hits.filter((h) => h.pageId === pageId).map((h) => h.id) })}>
              <ListChecks size={13} />
            </button>
            <button className="op-icon-btn small" title="Previous (Shift+Enter)" disabled={!hits.length} onClick={() => step(-1)}>
              <ChevronUp size={13} />
            </button>
            <button className="op-icon-btn small" title="Next (Enter)" disabled={!hits.length} onClick={() => step(1)}>
              <ChevronDown size={13} />
            </button>
          </div>
          {hits.length > 0 && (
            <div ref={list} className="op-find-list op-scroll">
              {hits.slice(0, MAX_SHOWN).map((h) => (
                <button key={h.id} className="op-find-hit" data-active={h.id === current || undefined} onClick={() => go(h)}>
                  {h.match === undefined ? (
                    <span className="op-truncate">{h.name}</span>
                  ) : (
                    <span className="op-truncate">
                      {h.before}
                      <mark>{h.match}</mark>
                      {h.after}
                    </span>
                  )}
                  {h.pageId !== pageId && <span className="note op-truncate">{doc.pages[h.pageId]?.name}</span>}
                </button>
              ))}
              {hits.length > MAX_SHOWN && <div className="op-label" style={{ padding: 6 }}>And {hits.length - MAX_SHOWN} more: type a little more to narrow them down.</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
