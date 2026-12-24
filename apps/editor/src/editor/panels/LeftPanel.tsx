import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Lock, Unlock, Frame as FrameIcon, Type, Square, Shapes, Plus, FileText, Copy, Trash2, Minus, Blend, Film, Sparkles, CodeXml, PanelTop, Component, Diamond } from 'lucide-react';
import { displayName, isAncestorOf, readerOf, type NodeRecord } from '@openpaper/core';
import { useEditor, setState, getState, showPage } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { askConfirm } from '../../ui/AskDialog.tsx';
import { componentKind } from '../component-actions.ts';
import { setView, useView } from '../view-prefs.ts';
import { ComponentsPanel } from './ComponentsPanel.tsx';
import { TokensPanel } from './TokensPanel.tsx';
import { fullName } from './Inspector.tsx';

function iconFor(n: NodeRecord, kind: ReturnType<typeof componentKind>) {
  if (kind) return kind === 'component' ? <Component size={13} /> : <Diamond size={13} />;
  if (n.isSection) return <PanelTop size={13} />;
  switch (n.component) {
    case 'Text':
      return <Type size={13} />;
    case 'SVG':
      return <Shapes size={13} />;
    case 'Rectangle':
      return <Square size={13} />;
    case 'Video':
      return <Film size={13} />;
    case 'Lottie':
      return <Sparkles size={13} />;
    case 'Embed':
      return <CodeXml size={13} />;
    default:
      return n.component.startsWith('Shader') ? <Blend size={13} /> : <FrameIcon size={13} />;
  }
}

async function deletePage(page: { id: string; name: string }) {
  const sure = await askConfirm({ title: 'Delete page', message: `Delete the page “${page.name}” and everything on it?`, submit: 'Delete', danger: true });
  if (sure) await command({ type: 'deletePage', pageId: page.id });
}

function PagesSection() {
  const doc = useEditor((s) => s.doc)!;
  const pageId = useEditor((s) => s.pageId);
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);

  return (
    <div style={{ borderBottom: '1px solid var(--op-border)', padding: '6px 6px 8px', flexShrink: 0 }}>
      <div className="op-panel-header">
        <button className="op-icon-btn small" aria-expanded={open} title={open ? 'Collapse pages' : 'Expand pages'} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <span className="title">Pages</span>
        <button
          className="op-icon-btn small"
          title="Add page"
          onClick={async () => {
            const r = await command<{ pageId?: string }>({ type: 'createPage' });
            if (r.pageId) showPage(r.pageId);
          }}
        >
          <Plus size={14} />
        </button>
      </div>
      {open && (
        <div className="op-scroll" style={{ maxHeight: 200 }}>
          {doc.pageList.map((item) => {
            if (item.type === 'divider') {
              return (
                <div key={item.id} className="op-tree-row" style={{ height: 14, paddingLeft: 10 }}>
                  <div style={{ flex: 1, height: 1, background: 'var(--op-border-strong)' }} />
                  <span className="actions">
                    <button className="op-icon-btn small" title="Remove divider" onClick={() => void command({ type: 'deletePage', pageId: item.id })}>
                      <Minus size={12} />
                    </button>
                  </span>
                </div>
              );
            }
            const page = doc.pages[item.id];
            if (!page) return null;
            return (
              <div
                key={item.id}
                className={`op-tree-row${item.id === pageId ? ' selected' : ''}`}
                style={{ paddingLeft: 10 }}
                onClick={() => showPage(item.id)}
                onDoubleClick={() => setRenaming(item.id)}
              >
                <FileText size={13} style={{ color: 'var(--op-text-3)', flexShrink: 0 }} />
                {renaming === item.id ? (
                  <input
                    className="op-input"
                    autoFocus
                    defaultValue={page.name}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      setRenaming(null);
                      const name = e.currentTarget.value.trim();
                      if (name && name !== page.name) void command({ type: 'updatePage', pageId: page.id, name });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <span className="name" title={page.name}>
                    {page.name}
                  </span>
                )}
                <span className="actions">
                  <button
                    className="op-icon-btn small"
                    title="Duplicate page"
                    onClick={(e) => {
                      e.stopPropagation();
                      void command({ type: 'duplicatePage', pageId: page.id });
                    }}
                  >
                    <Copy size={12} />
                  </button>
                  <button
                    className="op-icon-btn small"
                    title="Add divider below"
                    onClick={(e) => {
                      e.stopPropagation();
                      void command({ type: 'addDivider', afterId: page.id });
                    }}
                  >
                    <Minus size={12} />
                  </button>
                  <button
                    className="op-icon-btn small"
                    title="Delete page"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deletePage(page);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type DropPos = 'before' | 'after' | 'inside';
let dragIds: string[] = [];

/** Where a Shift+click range starts: the row picked last. */
let rangeFrom: string | null = null;

/** The rows from one to another as listed; a layer whose frame is in the range comes with it. */
function rowsBetween(from: string, to: string, expanded: ReadonlySet<string>): string[] {
  const s = getState();
  const doc = s.doc;
  const root = doc && s.pageId ? doc.pages[s.pageId]?.rootId : undefined;
  if (!doc || !root) return [to];
  const rows: string[] = [];
  const walk = (id: string) => {
    rows.push(id);
    if (expanded.has(id)) doc.nodes[id]?.children.forEach(walk);
  };
  doc.nodes[root]?.children.forEach(walk);
  const [a, b] = [rows.indexOf(from), rows.indexOf(to)];
  if (a < 0 || b < 0) return [to];
  const range = rows.slice(Math.min(a, b), Math.max(a, b) + 1);
  const reader = readerOf(doc);
  return range.filter((id) => !range.some((other) => other !== id && isAncestorOf(reader, other, id)));
}

/** The selection as a set, built once per selection rather than searched by every row on every update. */
let selectedSet: { of: readonly string[]; set: Set<string> } = { of: [], set: new Set() };
function isSelected(selection: readonly string[], id: string): boolean {
  if (selectedSet.of !== selection) selectedSet = { of: selection, set: new Set(selection) };
  return selectedSet.set.has(id);
}

const LayerRow = memo(function LayerRow({ id, depth, expanded, toggle }: { id: string; depth: number; expanded: Set<string>; toggle: (id: string, deep: boolean) => void }) {
  const node = useEditor((s) => s.doc?.nodes[id]);
  const selected = useEditor((s) => isSelected(s.selection, id));
  const hovered = useEditor((s) => s.hoverId === id);
  const agentColor = useEditor((s) => s.agents.find((a) => a.lastNodeId === id)?.color);
  const kind = useEditor((s) => (s.doc?.nodes[id] ? componentKind(s.doc, s.doc.nodes[id]) : null));
  const [renaming, setRenaming] = useState(false);
  const [drop, setDrop] = useState<DropPos | null>(null);
  if (!node) return null;
  const isOpen = expanded.has(id);
  const hasKids = node.children.length > 0;

  const onDrop = (pos: DropPos) => {
    const s = getState();
    const doc = s.doc!;
    const reader = readerOf(doc);
    const ids = dragIds.filter((d) => d !== id && !isAncestorOf(reader, d, id));
    if (!ids.length) return;
    let parentId: string;
    let index: number;
    if (pos === 'inside') {
      parentId = id;
      index = node.children.length;
    } else {
      parentId = node.parentId!;
      const siblings = doc.nodes[parentId]!.children.filter((c) => !ids.includes(c));
      index = siblings.indexOf(id) + (pos === 'after' ? 1 : 0);
    }
    void command({ type: 'move', moves: ids.map((nodeId, i) => ({ nodeId, parentId, index: index + i })) });
  };

  return (
    <>
      <div
        className={`op-tree-row${selected ? ' selected' : ''}${!node.isVisible ? ' dim' : ''}${drop ? ` drop-${drop}` : ''}`}
        style={{ paddingLeft: 8 + depth * 14, background: hovered && !selected ? 'var(--op-hover)' : undefined }}
        draggable
        onDragStart={(e) => {
          dragIds = getState().selection.includes(id) ? getState().selection : [id];
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          e.preventDefault();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const y = e.clientY - r.top;
          const pos: DropPos = node.component === 'Frame' && !node.instance && y > r.height * 0.3 && y < r.height * 0.7 ? 'inside' : y < r.height / 2 ? 'before' : 'after';
          setDrop(pos);
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={(e) => {
          e.preventDefault();
          const pos = drop;
          setDrop(null);
          if (pos) onDrop(pos);
        }}
        onMouseEnter={() => setState({ hoverId: id })}
        onMouseLeave={() => getState().hoverId === id && setState({ hoverId: null })}
        onClick={(e) => {
          const s = getState();
          if (e.shiftKey && s.selection.length) {
            const from = rangeFrom && s.selection.includes(rangeFrom) ? rangeFrom : s.selection[s.selection.length - 1]!;
            setState({ selection: rowsBetween(from, id, expanded) });
            rangeFrom = from;
            return;
          }
          rangeFrom = id;
          if (e.metaKey || e.ctrlKey) setState({ selection: s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id] });
          else setState({ selection: [id] });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!getState().selection.includes(id)) setState({ selection: [id] });
          setView({ menu: { x: e.clientX, y: e.clientY, world: null } });
        }}
        onDoubleClick={() => setRenaming(true)}
      >
        <button
          className="op-icon-btn small"
          style={{ visibility: hasKids ? 'visible' : 'hidden', width: 16 }}
          tabIndex={hasKids ? undefined : -1}
          aria-expanded={hasKids ? isOpen : undefined}
          aria-label={isOpen ? 'Collapse' : 'Expand'}
          title={`${isOpen ? 'Collapse' : 'Expand'} (Alt: everything in it)`}
          onClick={(e) => {
            e.stopPropagation();
            toggle(id, e.altKey);
          }}
        >
          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <span style={{ color: agentColor ?? 'var(--op-text-3)', display: 'flex', flexShrink: 0 }}>{iconFor(node, kind)}</span>
        {renaming ? (
          <input
            className="op-input"
            autoFocus
            defaultValue={node.label}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              setRenaming(false);
              const name = e.currentTarget.value.trim();
              if (name && name !== node.label) void command({ type: 'rename', nodeId: id, name });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <span className="name" title={fullName(node)}>
            {displayName(node)}
          </span>
        )}
        <span className={`actions${!node.isVisible || node.isLocked ? ' pinned' : ''}`}>
          <button
            className="op-icon-btn small"
            title={node.isLocked ? 'Unlock' : 'Lock'}
            onClick={(e) => {
              e.stopPropagation();
              void command({ type: 'setFlags', nodeIds: [id], isLocked: !node.isLocked });
            }}
          >
            {node.isLocked ? <Lock size={12} /> : <Unlock size={12} />}
          </button>
          <button
            className="op-icon-btn small"
            title={node.isVisible ? 'Hide' : 'Show'}
            onClick={(e) => {
              e.stopPropagation();
              void command({ type: 'setFlags', nodeIds: [id], isVisible: !node.isVisible });
            }}
          >
            {node.isVisible ? <Eye size={12} /> : <EyeOff size={12} />}
          </button>
        </span>
      </div>
      {isOpen && node.children.map((c) => <LayerRow key={c} id={c} depth={depth + 1} expanded={expanded} toggle={toggle} />)}
    </>
  );
});

function LayersSection() {
  const rootChildren = useEditor((s) => {
    const page = s.doc && s.pageId ? s.doc.pages[s.pageId] : undefined;
    return page ? s.doc!.nodes[page.rootId]?.children ?? [] : [];
  });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Stable, so rows (memoized) re-render only for their own changes.
  const toggle = useCallback(
    (id: string, deep: boolean) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        const open = !next.has(id);
        const set = (layer: string) => {
          if (open) next.add(layer);
          else next.delete(layer);
          if (deep) getState().doc?.nodes[layer]?.children.forEach(set);
        };
        set(id);
        return next;
      }),
    []
  );
  // Alt+L: fold everything up except the way to what is selected.
  const collapse = useView((v) => v.collapseEpoch);
  useEffect(() => {
    if (!collapse) return;
    const s = getState();
    const open = new Set<string>();
    for (const id of s.selection) {
      for (let n = s.doc?.nodes[id]; n?.parentId; n = s.doc?.nodes[n.parentId]) open.add(n.parentId);
    }
    setExpanded(open);
  }, [collapse]);

  // Reveal the selection in the tree (watched, not rendered from: the tree needn't re-render for it).
  useEffect(() => {
    const reveal = (selection: readonly string[]) => {
      const doc = getState().doc;
      if (!doc || !selection.length) return;
      const add: string[] = [];
      for (const id of selection) {
        let n = doc.nodes[id];
        while (n?.parentId) {
          const p = doc.nodes[n.parentId];
          if (!p || p.component === 'PageRoot') break;
          add.push(p.id);
          n = p;
        }
      }
      setExpanded((prev) => (add.some((id) => !prev.has(id)) ? new Set([...prev, ...add]) : prev));
    };
    reveal(getState().selection);
    return useEditor.subscribe((s, prev) => {
      if (s.selection !== prev.selection) reveal(s.selection);
    });
  }, []);

  const empty = useMemo(() => rootChildren.length === 0, [rootChildren]);
  return (
    <div className="op-scroll" style={{ flex: 1, padding: '6px 6px 24px' }}>
      <div className="op-panel-header" style={{ paddingLeft: 10 }}>
        <span className="title">Layers</span>
      </div>
      {empty ? (
        <div className="op-empty">
          Draw a frame (F) or ask an agent to design something.
        </div>
      ) : (
        rootChildren.map((id) => <LayerRow key={id} id={id} depth={0} expanded={expanded} toggle={toggle} />)
      )}
    </div>
  );
}

export function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  return (
    <div className="op-panel left">
      <div className="op-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'layers'} className={`op-tab${tab === 'layers' ? ' active' : ''}`} onClick={() => setState({ leftTab: 'layers' })}>
          <span className="op-tab-label">Layers</span>
        </button>
        <button role="tab" aria-selected={tab === 'tokens'} className={`op-tab${tab === 'tokens' ? ' active' : ''}`} onClick={() => setState({ leftTab: 'tokens' })}>
          <span className="op-tab-label">Tokens</span>
        </button>
        <button role="tab" aria-selected={tab === 'components'} className={`op-tab${tab === 'components' ? ' active' : ''}`} onClick={() => setState({ leftTab: 'components' })}>
          <span className="op-tab-label">Components</span>
        </button>
      </div>
      <div key={tab} className="op-tab-panel">
        {tab === 'layers' ? (
          <>
            <PagesSection />
            <LayersSection />
          </>
        ) : tab === 'tokens' ? (
          <TokensPanel />
        ) : (
          <ComponentsPanel />
        )}
      </div>
    </div>
  );
}
