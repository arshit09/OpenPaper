/** Every command by name, for quick actions and menus: the keyboard shortcuts, and the ones without a key. */
import { isCanvas, isShaderComponent, styleMapToCss, FREEFORM_DISPLAY, displayName } from '@openpaper/core';
import { getState, isReadOnly, setState, type EditorState, type Tool } from '../state/store.ts';
import { client, refuseReadOnly } from '../sync/session.ts';
import { makeSection, notify, selectedNodes } from './actions.ts';
import { rotateBy } from './arrange-actions.ts';
import { zoomTo } from './canvas/Canvas.tsx';
import { pasteFromMenu } from './clipboard.ts';
import { componentKind, dissolveComponents, goToComponent, hasOverrides, resetInstances } from './component-actions.ts';
import { bindingLabel, parseBinding } from './hotkeys.ts';
import { selectLike } from './select-actions.ts';
import { editPoints, hasPoints } from './shape-actions.ts';
import { changesDesign, MAC, SHORTCUTS, type Shortcut } from './shortcuts.ts';
import { clearGuides } from './view-actions.ts';
import { getView, setPrefs } from './view-prefs.ts';

export interface Command {
  id: string;
  label: string;
  /** Section it belongs to (Tools, View, Edit…). */
  group: string;
  /** Its key, as shown. */
  keys?: string;
  /** Changes the design, so it is refused while an older version is on screen. */
  changes: boolean;
  enabled: (s: EditorState) => boolean;
  run: () => void;
}

const selected = (s: EditorState) => s.selection.length > 0;
const always = () => true;
const tool = (t: Tool) => () => setState({ tool: t });

/** The browser's own copy and cut events, which the editor fills in. */
const clipboardEvent = (what: 'copy' | 'cut') => () => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  document.execCommand(what);
};

async function copyText(text: string | Promise<string>, done: string) {
  try {
    await navigator.clipboard.writeText(await text);
    notify('copy', done);
  } catch (error) {
    notify('copy', error instanceof Error ? error.message : 'Copy failed');
  }
}

/** The CSS of the selected layers, one block each when there are several. */
function copyCss() {
  const nodes = selectedNodes();
  const css = nodes.map((n) => {
    const { display, ...rest } = n.styles;
    const styles = display === FREEFORM_DISPLAY ? { position: 'relative', ...rest } : n.styles;
    return nodes.length > 1 ? `/* ${displayName(n)} */\n${styleMapToCss(styles, '\n')}` : styleMapToCss(styles, '\n');
  });
  void copyText(css.join('\n\n'), 'Copied as CSS');
}

function copySvg() {
  const s = getState();
  const node = selectedNodes()[0];
  if (!s.doc || !node) return;
  const svg = node.component === 'SVG' && node.svg
    ? node.svg
    : client.request<{ data: string }>('export.render', { fileId: s.doc.id, nodeId: node.id, format: 'svg', scale: 1 }).then((r) => new TextDecoder().decode(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))));
  void copyText(svg, 'Copied as SVG');
}

const extra = (id: string, group: string, label: string, run: () => void, more: Partial<Command> = {}): Command => ({ id, group, label, run, changes: false, enabled: always, ...more });
const change = { changes: true };
const onSelection = { enabled: selected };

const EXTRA: Command[] = [
  extra('tool-polygon', 'Tools', 'Polygon', tool('polygon'), change),
  extra('tool-star', 'Tools', 'Star', tool('star'), change),
  extra('zoom-50', 'View', 'Zoom to 50%', () => zoomTo(0.5)),
  extra('zoom-200', 'View', 'Zoom to 200%', () => zoomTo(2)),
  extra('snap', 'View', 'Snap to layers and guides', () => {
    setPrefs({ snap: !getView().snap });
    notify('snap', `Snapping ${getView().snap ? 'on' : 'off'}`);
  }),
  extra('guides-clear', 'View', 'Remove all guides from this page', clearGuides, change),
  extra('settings', 'View', 'Settings', () => setState({ showSettings: true })),
  extra('panel-agents', 'View', 'Agents panel', () => setState({ uiHidden: false, panelsCollapsed: false, rightTab: 'agents' })),
  extra('panel-version', 'View', 'Version control panel', () => setState({ uiHidden: false, panelsCollapsed: false, rightTab: 'version' })),
  extra('same-fill', 'Selection', 'Select layers with the same fill', () => selectLike('fill'), onSelection),
  extra('same-border', 'Selection', 'Select layers with the same border', () => selectLike('border'), onSelection),
  extra('same-text', 'Selection', 'Select text with the same style', () => selectLike('text'), onSelection),
  extra('same-shadow', 'Selection', 'Select layers with the same shadow', () => selectLike('shadow'), onSelection),
  extra('same-kind', 'Selection', 'Select layers of the same kind', () => selectLike('kind'), onSelection),
  extra('copy', 'Edit', 'Copy', clipboardEvent('copy'), { ...onSelection, keys: 'Mod+C' }),
  extra('cut', 'Edit', 'Cut', clipboardEvent('cut'), { ...onSelection, ...change, keys: 'Mod+X' }),
  extra('paste', 'Edit', 'Paste', () => void pasteFromMenu(), { ...change, keys: 'Mod+V' }),
  extra('copy-css', 'Edit', 'Copy as CSS', copyCss, onSelection),
  extra('copy-svg', 'Edit', 'Copy as SVG', copySvg, { enabled: (s) => selected(s) && !isShaderComponent(s.doc?.nodes[s.selection[0]!]?.component ?? '') }),
  extra('make-section', 'Arrange', 'Section around the selection', () => void makeSection(), { ...change, enabled: (s) => s.selection.length > 0 && s.selection.every((id) => isCanvas(s.doc?.nodes[s.doc.nodes[id]?.parentId ?? ''])) }),
  extra('go-to-component', 'Arrange', 'Go to component', goToComponent, { enabled: (s) => s.selection.length > 0 && !!s.doc?.nodes[s.selection[0]!]?.instance }),
  extra('reset-instance', 'Arrange', 'Reset all changes', resetInstances, { ...change, enabled: (s) => s.selection.some((id) => !!s.doc?.nodes[id] && hasOverrides(s.doc, s.doc.nodes[id]!)) }),
  extra('dissolve-component', 'Arrange', 'Turn component into a frame', () => void dissolveComponents(), { ...change, enabled: (s) => s.selection.some((id) => !!s.doc?.nodes[id] && componentKind(s.doc, s.doc.nodes[id]!) === 'component') }),
  extra('edit-points', 'Arrange', 'Edit points', () => void editPoints(), { ...change, enabled: (s) => s.selection.length === 1 && !!s.doc?.nodes[s.selection[0]!] && hasPoints(s.doc.nodes[s.selection[0]!]!) }),
  extra('rotate-left', 'Arrange', 'Rotate 90° left', () => rotateBy(-90), { ...onSelection, ...change }),
  extra('rotate-right', 'Arrange', 'Rotate 90° right', () => rotateBy(90), { ...onSelection, ...change }),
];

const CODES: Record<string, string> = { '.': 'Period', ',': 'Comma' };

/** The key press a binding stands for: shortcuts read their direction from it. */
function pressOf(binding: string): KeyboardEvent {
  const b = parseBinding(binding, MAC);
  return new KeyboardEvent('keydown', { key: b.key, code: CODES[b.key] ?? '', ctrlKey: b.ctrl, metaKey: b.meta, altKey: b.alt, shiftKey: b.shift });
}

/** Keys that make sense only when pressed: cancelling, steps by arrow or number, the pen in use. */
const NOT_LISTED = new Set(['escape', 'pan-arrows', 'nudge', 'resize-keys', 'opacity', 'save', 'pen-finish', 'pen-undo', 'guide-delete', 'paste-on-top', 'points-finish', 'points-delete', 'points-nudge', 'points-all']);

function fromShortcut(sc: Shortcut): Command[] {
  if (!sc.run || !sc.keys || sc.hold || NOT_LISTED.has(sc.id)) return [];
  const { run } = sc;
  return (sc.each ?? [sc.label]).map((label, i) => {
    const key = sc.keys![i]!;
    return {
      id: i ? `${sc.id}:${i}` : sc.id,
      group: sc.group,
      // The notes in brackets are for the list of keys.
      label: label.replace(/ \([^)]*\)$|: .*$/, ''),
      // One command with several keys goes by the one the help shows first.
      keys: sc.each ? key : (sc.show?.[0] ?? key),
      changes: changesDesign(sc),
      enabled: sc.when ?? always,
      run: () => void run(pressOf(key), getState()),
    };
  });
}

let list: Command[] | null = null;
export function commands(): Command[] {
  const own = new Set(EXTRA.map((c) => c.id));
  return (list ??= [...SHORTCUTS.flatMap(fromShortcut).filter((c) => !own.has(c.id)), ...EXTRA].map((c) => (c.keys ? { ...c, keys: bindingLabel(c.keys, MAC) } : c)));
}

export function commandById(id: string): Command | undefined {
  return commands().find((c) => c.id === id);
}

export function runCommand(c: Command) {
  if (c.changes && isReadOnly()) return void refuseReadOnly();
  if (c.enabled(getState())) c.run();
}
