/** Finding layers like the selected ones. Pure. */
import { displayName, readSvgPaint, type NodeRecord } from '@openpaper/core';

type Nodes = Record<string, NodeRecord>;

/** From the layer up to its top-level frame. */
function chain(nodes: Nodes, id: string): NodeRecord[] {
  const out: NodeRecord[] = [];
  for (let n: NodeRecord | undefined = nodes[id]; n && n.component !== 'PageRoot'; n = n.parentId ? nodes[n.parentId] : undefined) out.push(n);
  return out;
}

function walk(nodes: Nodes, ids: readonly string[], visit: (n: NodeRecord) => void) {
  for (const id of ids) {
    const n = nodes[id];
    if (!n) continue;
    visit(n);
    walk(nodes, n.children, visit);
  }
}

/**
 * The layers that play the same part in the page's other artboards: the same kind and name, inside frames of the
 * same names (the artboard's own name doesn't count). The selected ones come first.
 */
export function matchingLayers(nodes: Nodes, top: readonly string[], selected: readonly string[]): string[] {
  const out = new Set(selected);
  const key = (n: NodeRecord) => {
    const names = chain(nodes, n.id).slice(0, -1).map(displayName);
    return names.length ? JSON.stringify([n.component, ...names]) : null;
  };
  const wanted = new Map<string, Set<string>>();
  for (const id of selected) {
    const path = chain(nodes, id);
    const k = nodes[id] && key(nodes[id]);
    // A layer directly on the canvas has no part to play in another artboard.
    if (k) wanted.set(k, (wanted.get(k) ?? new Set()).add(path[path.length - 1]!.id));
  }
  for (const board of top) {
    walk(nodes, nodes[board]?.children ?? [], (n) => {
      const from = n.isLocked ? undefined : wanted.get(key(n) ?? '');
      if (from && !from.has(board)) out.add(n.id);
    });
  }
  return [...out];
}

export type Likeness = 'fill' | 'border' | 'text' | 'shadow' | 'kind';

function trait(n: NodeRecord, by: Likeness): string | null {
  const s = n.styles;
  const lower = (v: string | null | undefined) => v?.toLowerCase() ?? null;
  switch (by) {
    case 'fill':
      if (n.component === 'SVG') return lower(readSvgPaint(n.svg ?? '').fill);
      return lower(n.component === 'Text' ? (s.color ?? '#000000') : (s.backgroundImage ?? s.backgroundColor ?? s.background));
    case 'border':
      if (n.component === 'SVG') return lower(readSvgPaint(n.svg ?? '').stroke);
      return lower([s.border, s.borderColor, s.borderWidth, s.borderStyle].filter(Boolean).join('|') || null);
    case 'text':
      return n.component === 'Text' ? lower([s.fontFamily, s.fontSize, s.fontWeight ?? '400', s.lineHeight, s.letterSpacing].join('|')) : null;
    case 'shadow':
      return lower(s.boxShadow);
    case 'kind':
      return n.component;
  }
}

/** Unlocked layers on the page with the fill, border, text style, shadow or kind of one of the selected. */
export function layersLike(nodes: Nodes, top: readonly string[], selected: readonly string[], by: Likeness): string[] {
  const wanted = new Set(selected.flatMap((id) => (nodes[id] ? [trait(nodes[id], by)] : [])).filter((t): t is string => t !== null));
  const out: string[] = [];
  if (wanted.size) walk(nodes, top, (n) => !n.isLocked && wanted.has(trait(n, by) ?? '') && out.push(n.id));
  return out;
}
