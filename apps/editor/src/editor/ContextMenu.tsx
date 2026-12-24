import { displayName, isCanvas, type NodeRecord } from '@openpaper/core';
import { getState, setState, useEditor } from '../state/store.ts';
import { Menu, type MenuEntry, type MenuItem } from '../ui/Menu.tsx';
import { chainOf, hitStack } from './canvas/geometry.ts';
import { commandById, runCommand } from './commands.ts';
import { componentKind, componentList, isPinned, mainOf, swapInstances } from './component-actions.ts';
import { pasteFromMenu } from './clipboard.ts';
import { hasPoints } from './shape-actions.ts';
import { getView, setView, useView, type MenuRequest } from './view-prefs.ts';

function item(id: string, more: Partial<MenuItem> = {}): MenuItem {
  const c = commandById(id);
  if (!c) throw new Error(`No command "${id}"`);
  return { id, label: c.label, keys: c.keys, disabled: !c.enabled(getState()) || (c.changes && !!getState().preview), run: () => runCommand(c), ...more };
}

/** The layers under the pointer, for picking one that others cover. */
function layersAt(at: MenuRequest): MenuItem | null {
  const s = getState();
  const doc = s.doc!;
  if (!at.world) return null;
  const ids = hitStack(at.x, at.y).filter((id) => doc.nodes[id] && !chainOf(doc, id).some((n) => n.isLocked));
  if (ids.length < 2) return null;
  return {
    id: 'select-layer',
    label: 'Select layer',
    items: ids.map((id) => ({ id, label: displayName(doc.nodes[id]!), checked: s.selection.includes(id), run: () => setState({ selection: [id] }) })),
  };
}

function entriesFor(at: MenuRequest): MenuEntry[] {
  const s = getState();
  const nodes = s.selection.map((id) => s.doc?.nodes[id]).filter((n): n is NodeRecord => !!n);
  const v = getView();
  const paste: MenuItem = at.world
    ? { ...item('paste'), id: 'paste-here', label: 'Paste here', keys: undefined, run: () => void pasteFromMenu({ x: at.x, y: at.y }) }
    : item('paste');
  if (!nodes.length) {
    return [
      paste,
      item('select-all'),
      'separator',
      item('zoom-fit'),
      item('zoom-100'),
      'separator',
      item('rulers', { checked: v.rulers }),
      item('layout-guides', { checked: v.layoutGuides }),
      item('pixel-grid', { label: 'Pixel grid', checked: v.pixelGrid }),
      item('outlines', { checked: v.outlines }),
      item('toggle-comments', { label: 'Comments', checked: !s.commentsHidden }),
      item('toggle-ui', { label: 'Panels and toolbar', checked: !s.uiHidden }),
      'separator',
      item('present'),
      item('find'),
      item('quick-actions'),
    ];
  }
  const one = nodes.length === 1 ? nodes[0]! : null;
  const frames = nodes.some((n) => n.component === 'Frame' && n.children.length > 0);
  const hidden = nodes.every((n) => !n.isVisible);
  const locked = nodes.every((n) => n.isLocked);
  const layers = layersAt(at);
  const kinds = nodes.map((n) => componentKind(s.doc!, n));
  const instances = kinds.every((k) => k === 'instance');
  const swaps = instances && !nodes.some((n) => isPinned(s.doc!, n)) ? componentList(s.doc!) : [];
  const component: MenuItem[] = [
    ...(kinds.includes('component') ? [] : [item('create-component')]),
    ...(nodes.some((n) => n.instance) ? [item('go-to-component')] : []),
    ...(swaps.length > 1 ? [{ id: 'swap-instance', label: 'Swap instance', items: swaps.map((c) => ({ id: c.id, label: displayName(c), checked: nodes.every((n) => mainOf(s.doc!, n) === c), run: () => swapInstances(c.id) })) }] : []),
    ...(nodes.some((n) => n.instance) ? [item('reset-instance')] : []),
    ...(instances ? [item('detach-instance')] : []),
    ...(kinds.every((k) => k === 'component') ? [item('dissolve-component', { label: 'Turn into a frame' })] : []),
  ];
  return [
    item('copy'),
    item('cut'),
    paste,
    item('paste-replace', { label: 'Paste to replace' }),
    {
      id: 'copy-as',
      label: 'Copy as',
      items: ['copy-png', 'copy-svg', 'copy-css', 'copy-tailwind', 'copy-react', 'copy-styles', 'copy-link'].map((id) => item(id, { label: commandById(id)!.label.replace(/^Copy (as )?/, '').replace(/^\w/, (c) => c.toUpperCase()) })),
    },
    item('paste-styles'),
    item('duplicate'),
    item('repeat-grid', { label: 'Repeat in a grid…' }),
    item('delete'),
    'separator',
    ...(layers ? [layers] : []),
    {
      id: 'select-more',
      label: 'Select',
      items: [item('select-parent', { label: 'Parent' }), item('select-children', { label: 'Children', disabled: !frames }), item('select-others', { label: 'Others next to it' }), 'separator', item('select-matching', { label: 'Matching layers' }), item('same-fill', { label: 'Same fill' }), item('same-border', { label: 'Same border' }), item('same-text', { label: 'Same text style' }), item('same-shadow', { label: 'Same shadow' }), item('same-kind', { label: 'Same kind' })],
    },
    'separator',
    ...component,
    'separator',
    item('front'),
    item('back'),
    'separator',
    item('group'),
    item('wrap-frame'),
    ...(nodes.every((n) => isCanvas(s.doc?.nodes[n.parentId ?? ''])) ? [item('make-section', { label: 'Create section' })] : []),
    ...(!instances && nodes.some((n) => n.component === 'Frame') ? [item('ungroup')] : []),
    item('add-flex'),
    ...(nodes.length > 1 ? [item('mask')] : []),
    ...(!instances && (nodes.length > 1 || frames) ? [{ id: 'combine', label: 'Combine shapes', items: ['union', 'subtract', 'intersect', 'exclude', 'flatten'].map((id) => item(id)) }] : []),
    ...(one && hasPoints(one) ? [item('edit-points')] : []),
    ...(nodes.length > 1 || frames ? [item('tidy', { label: 'Tidy up' })] : []),
    'separator',
    item('flip-x'),
    item('flip-y'),
    item('rotate-right'),
    'separator',
    item('hide', { label: hidden ? 'Show' : 'Hide' }),
    item('lock', { label: locked ? 'Unlock' : 'Lock' }),
    item('focus', { label: v.focus ? 'Leave focus' : 'Focus on this' }),
    item('rename', { label: one ? 'Rename' : 'Rename all…' }),
    'separator',
    item('ask-agent', { label: 'Ask the agent' }),
    item('export', { label: 'Export…' }),
  ];
}

/** Right-click menu of the canvas and the layer list. */
export function ContextMenu() {
  const at = useView((v) => v.menu);
  // A file closed under the menu takes it along.
  const open = useEditor((s) => !!s.doc);
  if (!at || !open) return null;
  return <Menu key={`${at.x},${at.y}`} label="Layer actions" anchor={{ x: at.x, y: at.y }} entries={entriesFor(at)} onClose={() => setView({ menu: null })} />;
}
