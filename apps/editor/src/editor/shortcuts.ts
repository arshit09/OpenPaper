import { useEffect } from 'react';
import { getState, replayAnimations, setAnimationsPaused, setState, type EditorState, type Tool } from '../state/store.ts';
import { redo, refuseReadOnly, undo } from '../sync/session.ts';
import { isTyping, zoomStep, zoomTo, zoomToFit } from './canvas/Canvas.tsx';
import { cancelGesture, endZoomMode, gestureKind, refreshGesture, resetModes, setModes, setSpaceHeld, startKeyPan } from './canvas/interactions.ts';
import { isMacPlatform, matchBinding, type Modifier } from './hotkeys.ts';
import * as act from './actions.ts';
import * as arrange from './arrange-actions.ts';
import { finishPen, penActive, penUndo } from './canvas/pen.ts';
import { finishVector, vectorActive, vectorDelete, vectorNudge, vectorPointsSelected, vectorSelectAll } from './canvas/vector-edit.ts';
import { armPasteOnTop, pasteToReplace } from './clipboard.ts';
import { createComponent, detachInstances } from './component-actions.ts';
import { presentArtboards } from './present-actions.ts';
import { selectMatching } from './select-actions.ts';
import * as shape from './shape-actions.ts';
import { getView, setPrefs, setView, type ViewPrefs } from './view-prefs.ts';
import { deleteGuide, toggleFocus } from './view-actions.ts';

export const MAC = isMacPlatform();

export const SHORTCUT_GROUPS = ['Tools', 'View', 'Selection', 'Edit', 'Arrange', 'Text'] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/**
 * One keyboard shortcut. The key handler and the help dialog both read this registry.
 * Bindings use `hotkeys.ts` notation; `Mod` is Ctrl (⌘ on macOS).
 */
export interface Shortcut {
  id: string;
  label: string;
  group: ShortcutGroup;
  keys?: string[];
  /** Shown in the help instead of `keys` (when the full list is noisy). */
  show?: string[];
  /** What each of `keys` does, for the ones that do different things (quick actions lists them apart). */
  each?: string[];
  /** Mouse gestures and keys of the text editor: shown in the help only, handled where they happen. */
  gestures?: string[];
  /** Spring-loaded: active while the key is held. */
  hold?: boolean;
  /** Modifiers that may be held or not. */
  tolerate?: Modifier[];
  /** Keeps firing while the key auto-repeats. */
  repeat?: boolean;
  /** Leave the browser's default action alone (the paste event). */
  native?: boolean;
  /** Also works while a dialog is open. */
  global?: boolean;
  when?: (s: EditorState) => boolean;
  /** Return false to let the key fall through; a function runs when the key is released. */
  run?: (e: KeyboardEvent, s: EditorState) => void | false | (() => void);
}

const hasSelection = (s: EditorState) => s.selection.length > 0;
const tool = (t: Tool) => () => setState({ tool: t });
const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
const arrow = (e: KeyboardEvent, by: number) => ({
  dx: e.key === 'ArrowLeft' ? -by : e.key === 'ArrowRight' ? by : 0,
  dy: e.key === 'ArrowUp' ? -by : e.key === 'ArrowDown' ? by : 0,
});
const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const toggle = (pref: keyof ViewPrefs, name: string) => () => {
  const on = !getView()[pref];
  setPrefs({ [pref]: on });
  act.notify(pref, `${name} ${on ? 'on' : 'off'}`);
};
/** Size of one arrow key step (Shift takes the bigger one). */
const step = (e: KeyboardEvent) => (e.shiftKey ? getView().bigNudge : getView().nudge);
const up = (e: KeyboardEvent) => (e.code === 'Period' ? 1 : -1);

/** Tool, edit and arrange shortcuts that only look, copy or move the view: they still work on an older version. */
const READ_ONLY_SAFE = new Set(['tool-move', 'tool-hand', 'copy', 'copy-styles', 'copy-png', 'copy-tailwind', 'copy-react', 'copy-link', 'export', 'save', 'copy-css', 'copy-svg']);
export const changesDesign = (sc: Shortcut) => (sc.group === 'Tools' || sc.group === 'Edit' || sc.group === 'Arrange' || sc.group === 'Text') && !READ_ONLY_SAFE.has(sc.id);

/** Codes of keys currently down (arrow panning reads them). */
const pressed = new Set<string>();

export const SHORTCUTS: Shortcut[] = [
  // ---- Tools ----
  { id: 'tool-move', group: 'Tools', label: 'Move', keys: ['V'], run: tool('select') },
  { id: 'tool-hand', group: 'Tools', label: 'Hand', keys: ['H'], run: tool('hand') },
  { id: 'tool-scale', group: 'Tools', label: 'Scale (layers and everything in them)', keys: ['K'], run: tool('scale') },
  { id: 'tool-frame', group: 'Tools', label: 'Frame', keys: ['F', 'A'], run: tool('frame') },
  { id: 'tool-section', group: 'Tools', label: 'Section', keys: ['Shift+S'], run: tool('section') },
  { id: 'tool-rectangle', group: 'Tools', label: 'Rectangle', keys: ['R'], run: tool('rectangle') },
  { id: 'tool-ellipse', group: 'Tools', label: 'Ellipse', keys: ['O'], run: tool('ellipse') },
  { id: 'tool-line', group: 'Tools', label: 'Line', keys: ['L'], run: tool('line') },
  { id: 'tool-arrow', group: 'Tools', label: 'Arrow', keys: ['Shift+L'], run: tool('arrow') },
  {
    id: 'tool-text',
    group: 'Tools',
    label: 'Text (edits a selected text layer)',
    keys: ['T'],
    run: (_e, s) => {
      const node = s.selection.length === 1 ? s.doc?.nodes[s.selection[0]!] : undefined;
      if (node?.component === 'Text' && !node.isLocked) setState({ editingTextId: node.id });
      else setState({ tool: 'text' });
    },
  },
  { id: 'tool-pencil', group: 'Tools', label: 'Pencil', keys: ['P'], run: tool('pencil') },
  { id: 'tool-pen', group: 'Tools', label: 'Pen (click for corners, drag for curves)', keys: ['Shift+P'], run: tool('pen') },
  { id: 'pen-finish', group: 'Tools', label: 'Finish the pen’s path', keys: ['Enter'], when: penActive, run: () => void finishPen() },
  { id: 'pen-undo', group: 'Tools', label: 'Take back the pen’s last point', keys: ['Backspace', 'Delete', 'Mod+Z'], show: ['Backspace'], repeat: true, when: penActive, run: penUndo },
  { id: 'points-finish', group: 'Tools', label: 'Finish editing points', keys: ['Enter', 'Escape'], when: () => vectorActive() && !gestureKind(), run: finishVector },
  { id: 'points-delete', group: 'Tools', label: 'Delete the selected points', keys: ['Delete', 'Backspace'], show: ['Delete'], when: vectorActive, run: vectorDelete },
  {
    id: 'points-nudge',
    group: 'Tools',
    label: 'Nudge the selected points (Shift: a bigger step)',
    keys: ARROWS,
    show: ['Arrows'],
    tolerate: ['Shift'],
    repeat: true,
    when: vectorPointsSelected,
    run: (e) => {
      const { dx, dy } = arrow(e, step(e));
      vectorNudge(dx, dy);
    },
  },
  { id: 'points-all', group: 'Tools', label: 'Select all points', keys: ['Mod+A'], when: vectorActive, run: vectorSelectAll },
  { id: 'points-drag', group: 'Tools', label: 'Pull curve handles out of a point / bend one side only', gestures: ['Alt+Drag point', 'Alt+Drag handle'] },
  { id: 'points-switch', group: 'Tools', label: 'Corner to curve and back / add a point', gestures: ['Double-click point', 'Click line'] },
  { id: 'tool-comment', group: 'Tools', label: 'Comment', keys: ['C', 'Y'], run: tool('comment') },
  { id: 'shaders', group: 'Tools', label: 'Shaders', keys: ['S'], run: (_e, s) => setState({ showShaders: !s.showShaders }) },
  { id: 'eyedropper', group: 'Tools', label: 'Pick color (fills the selection, or copies it)', keys: ['I'], run: () => void act.eyedropper() },
  { id: 'place-image', group: 'Tools', label: 'Place image', keys: ['Mod+Shift+K'], run: act.placeImage },
  {
    id: 'pan',
    group: 'Tools',
    label: 'Pan (hold and drag)',
    keys: ['Space'],
    hold: true,
    gestures: ['Middle-drag'],
    tolerate: ['Alt', 'Shift'],
    run: () => {
      setSpaceHeld(true);
      return () => setSpaceHeld(false);
    },
  },
  {
    id: 'zoom-tool',
    group: 'Tools',
    label: 'Zoom tool: click to zoom in, Alt+click out, drag an area',
    keys: MAC ? ['Z'] : ['Z', 'Ctrl+Space'],
    hold: true,
    tolerate: ['Alt'],
    run: () => {
      setModes({ zoom: true });
      return endZoomMode;
    },
  },
  {
    id: 'escape',
    group: 'Tools',
    label: 'Back to Move, then select parent',
    keys: ['Escape'],
    tolerate: ['Ctrl'],
    run: (e, s) => {
      if (gestureKind()) cancelGesture();
      else if (penActive()) void finishPen();
      else if (s.showShaders) setState({ showShaders: false });
      else if (s.tool !== 'select') setState({ tool: 'select' });
      else if (!s.selection.length && getView().focus) toggleFocus();
      else if (e.ctrlKey) setState({ selection: [] });
      else act.selectParent();
    },
  },

  // ---- View ----
  { id: 'quick-actions', group: 'View', label: 'Quick actions: find and run any command', keys: ['Mod+P', 'Mod+Shift+P'], show: ['Mod+P'], run: () => setView({ palette: true }) },
  { id: 'find', group: 'View', label: 'Find layers and text', keys: ['Mod+F'], run: () => setView({ find: 'find' }) },
  { id: 'present', group: 'View', label: 'Present artboards full screen', keys: ['Mod+Alt+Enter', 'Mod+Enter'], run: presentArtboards },
  { id: 'zoom-in', group: 'View', label: 'Zoom in', keys: ['=', '+', 'Mod+=', 'Mod++'], show: ['+', 'Mod++'], repeat: true, run: () => zoomStep(1) },
  { id: 'zoom-out', group: 'View', label: 'Zoom out', keys: ['-', 'Mod+-', 'Mod+Shift+-'], show: ['-', 'Mod+-'], repeat: true, run: () => zoomStep(-1) },
  { id: 'zoom-100', group: 'View', label: 'Zoom to 100%', keys: ['Shift+0', 'Mod+0'], run: () => zoomTo(1) },
  { id: 'zoom-fit', group: 'View', label: 'Zoom to fit', keys: ['Shift+1'], run: () => zoomToFit() },
  {
    id: 'zoom-selection',
    group: 'View',
    label: 'Zoom to selection',
    keys: ['Shift+2'],
    run: (_e, s) => zoomToFit(s.selection.length ? s.selection : undefined),
  },
  { id: 'zoom-wheel', group: 'View', label: 'Zoom at the pointer', gestures: ['Mod+Scroll', 'Pinch'] },
  { id: 'scroll-pan', group: 'View', label: 'Scroll / scroll sideways', gestures: ['Scroll', 'Shift+Scroll'] },
  {
    id: 'pan-arrows',
    group: 'View',
    label: 'Pan (nothing selected; Shift = faster)',
    keys: ARROWS,
    show: ['Arrows'],
    tolerate: ['Shift'],
    repeat: true,
    when: (s) => !hasSelection(s),
    run: () =>
      startKeyPan(() => {
        const l = pressed.has('ArrowLeft');
        const r = pressed.has('ArrowRight');
        const u = pressed.has('ArrowUp');
        const d = pressed.has('ArrowDown');
        if (!l && !r && !u && !d) return null;
        return { x: (l ? 1 : 0) - (r ? 1 : 0), y: (u ? 1 : 0) - (d ? 1 : 0), fast: pressed.has('ShiftLeft') || pressed.has('ShiftRight') };
      }),
  },
  { id: 'artboard-next', group: 'View', label: 'Next / previous artboard', keys: ['N', 'Shift+N'], each: ['Next artboard', 'Previous artboard'], repeat: true, run: (e) => act.goToArtboard(e.shiftKey ? -1 : 1) },
  {
    id: 'artboard-step',
    group: 'View',
    label: 'Previous / next artboard at this zoom',
    keys: ['Home', 'End'],
    each: ['Previous artboard at this zoom', 'Next artboard at this zoom'],
    repeat: true,
    run: (e) => act.goToArtboard(e.key === 'Home' ? -1 : 1, true),
  },
  { id: 'page-next', group: 'View', label: 'Next / previous page', keys: ['PageDown', 'PageUp'], each: ['Next page', 'Previous page'], repeat: true, run: (e) => act.goToPage(e.key === 'PageUp' ? -1 : 1) },
  {
    id: 'measure',
    group: 'View',
    label: 'Measure distances (hover another layer)',
    keys: ['Alt'],
    hold: true,
    tolerate: ['Mod', 'Ctrl', 'Shift'],
    run: () => {
      setModes({ alt: true });
      return () => setModes({ alt: false });
    },
  },
  {
    id: 'toggle-ui',
    group: 'View',
    label: 'Show / hide UI',
    keys: ['.', 'Mod+.', 'Mod+\\'],
    show: ['.', 'Mod+\\'],
    run: (_e, s) => {
      setState({ uiHidden: !s.uiHidden });
      if (!s.uiHidden) act.notify('ui', `UI hidden. Press . or ${MAC ? '⌘\\' : 'Ctrl+\\'} to bring it back`, 2400);
    },
  },
  {
    id: 'collapse-panels',
    group: 'View',
    label: 'Collapse / expand panels',
    keys: ['Shift+\\', 'Shift+.', 'Mod+Shift+\\'],
    run: (_e, s) => setState(s.uiHidden ? { uiHidden: false, panelsCollapsed: false } : { panelsCollapsed: !s.panelsCollapsed }),
  },
  { id: 'rulers', group: 'View', label: 'Rulers and guides', keys: ['Shift+R'], run: toggle('rulers', 'Rulers') },
  { id: 'guide-delete', group: 'View', label: 'Delete the selected guide', keys: ['Delete', 'Backspace'], show: ['Delete'], when: () => !!getView().guide, run: deleteGuide },
  { id: 'layout-guides', group: 'View', label: 'Layout guides', keys: ['Shift+G'], run: toggle('layoutGuides', 'Layout guides') },
  { id: 'pixel-grid', group: 'View', label: 'Pixel grid (from 800%)', keys: ["Shift+'"], run: toggle('pixelGrid', 'Pixel grid') },
  { id: 'outlines', group: 'View', label: 'Outlines', keys: ['Shift+O', 'Mod+Shift+O'], run: toggle('outlines', 'Outlines') },
  { id: 'focus', group: 'View', label: 'Focus on the selection (hide the rest)', keys: ['Alt+F'], run: toggleFocus },
  { id: 'animations', group: 'View', label: 'Pause / play animations', keys: ['Alt+P'], run: (_e, s) => setAnimationsPaused(!s.animationsPaused) },
  { id: 'animations-replay', group: 'View', label: 'Replay animations', keys: ['Alt+Shift+P'], run: replayAnimations },
  { id: 'panel-layers', group: 'View', label: 'Layers panel', keys: ['Alt+1'], run: () => setState({ uiHidden: false, panelsCollapsed: false, leftTab: 'layers' }) },
  { id: 'panel-tokens', group: 'View', label: 'Tokens panel', keys: ['Alt+2'], run: () => setState({ uiHidden: false, panelsCollapsed: false, leftTab: 'tokens' }) },
  { id: 'panel-components', group: 'View', label: 'Components panel', keys: ['Alt+3'], run: () => setState({ uiHidden: false, panelsCollapsed: false, leftTab: 'components' }) },
  { id: 'panel-design', group: 'View', label: 'Design panel', keys: ['Alt+8'], run: () => setState({ uiHidden: false, panelsCollapsed: false, rightTab: 'design' }) },
  { id: 'panel-code', group: 'View', label: 'Code panel', keys: ['Alt+9'], run: () => setState({ uiHidden: false, panelsCollapsed: false, rightTab: 'code' }) },
  { id: 'panel-comments', group: 'View', label: 'Comments panel', keys: ['Alt+0'], run: () => setState({ uiHidden: false, panelsCollapsed: false, rightTab: 'comments' }) },
  { id: 'collapse-layers', group: 'View', label: 'Collapse the layer list', keys: ['Alt+L'], run: () => setView((v) => ({ collapseEpoch: v.collapseEpoch + 1 })) },
  {
    id: 'toggle-comments',
    group: 'View',
    label: 'Show / hide comments',
    keys: ['Shift+C'],
    run: (_e, s) => {
      setState({ commentsHidden: !s.commentsHidden });
      act.notify('comments', s.commentsHidden ? 'Comments visible' : 'Comments hidden');
    },
  },
  {
    id: 'help',
    group: 'View',
    label: 'Keyboard shortcuts',
    keys: ['Ctrl+Shift+/', 'Mod+Shift+/', 'Mod+/'],
    show: MAC ? ['Ctrl+Shift+?', 'Mod+/'] : ['Ctrl+Shift+?', 'Ctrl+/'],
    global: true,
    run: (_e, s) => setState({ showShortcuts: !s.showShortcuts }),
  },

  // ---- Selection ----
  { id: 'select-all', group: 'Selection', label: 'Select all', keys: ['Mod+A'], run: act.selectAll },
  { id: 'select-others', group: 'Selection', label: 'Select others', keys: ['Mod+Shift+A'], run: act.selectOthers },
  { id: 'select-next', group: 'Selection', label: 'Select next / previous', keys: ['Tab', 'Shift+Tab'], each: ['Select next', 'Select previous'], repeat: true, run: (e) => act.selectSibling(e.shiftKey ? -1 : 1) },
  { id: 'select-children', group: 'Selection', label: 'Select children / edit text or points', keys: ['Enter'], repeat: true, run: act.selectChildren },
  { id: 'select-parent', group: 'Selection', label: 'Select parent', keys: ['Shift+Enter', '\\'], repeat: true, run: act.selectParent },
  { id: 'select-add', group: 'Selection', label: 'Add to / remove from selection', gestures: ['Shift+Click'] },
  { id: 'select-deep', group: 'Selection', label: 'Select inside frames', gestures: ['Mod+Click'] },
  { id: 'select-drill', group: 'Selection', label: 'Select one level deeper / edit text or points', gestures: ['Double-click'] },
  { id: 'select-area', group: 'Selection', label: 'Select an area', gestures: ['Drag on empty canvas'] },
  { id: 'select-area-deep', group: 'Selection', label: 'Select an area inside frames', gestures: ['Mod+Drag'] },
  { id: 'select-range', group: 'Selection', label: 'Select a range in the layer list / add one', gestures: ['Shift+Click', 'Mod+Click'] },
  { id: 'select-matching', group: 'Selection', label: 'Select matching layers in other artboards', keys: ['Mod+Alt+A'], when: hasSelection, run: selectMatching },

  // ---- Edit ----
  { id: 'undo', group: 'Edit', label: 'Undo', keys: ['Mod+Z'], repeat: true, run: () => void undo() },
  { id: 'redo', group: 'Edit', label: 'Redo', keys: ['Mod+Shift+Z', 'Mod+Y'], repeat: true, run: () => void redo() },
  {
    id: 'ask-agent',
    group: 'Edit',
    label: 'Ask the agent (about the selection)',
    keys: ['Mod+K'],
    run: (_e, s) => {
      if (s.selection.length) setState({ selectionPrompt: true });
      else document.querySelector<HTMLTextAreaElement>('.op-dock-composer textarea')?.focus();
    },
  },
  { id: 'cut', group: 'Edit', label: 'Cut', show: ['Mod+X'] },
  { id: 'copy', group: 'Edit', label: 'Copy (as HTML)', show: ['Mod+C'] },
  { id: 'paste', group: 'Edit', label: 'Paste (into a selected frame)', show: ['Mod+V'] },
  { id: 'paste-on-top', group: 'Edit', label: 'Paste on top of the selection', keys: ['Mod+Shift+V'], native: true, run: armPasteOnTop },
  { id: 'paste-replace', group: 'Edit', label: 'Paste to replace the selection', keys: ['Mod+Shift+R'], when: hasSelection, run: () => void pasteToReplace() },
  { id: 'copy-styles', group: 'Edit', label: 'Copy styles', keys: ['Mod+Alt+C'], when: hasSelection, run: act.copyStyles },
  { id: 'paste-styles', group: 'Edit', label: 'Paste styles', keys: ['Mod+Alt+V'], when: hasSelection, run: act.pasteStyles },
  { id: 'duplicate', group: 'Edit', label: 'Duplicate (again after moving the copy: same step)', keys: ['Mod+D'], repeat: true, run: act.duplicateSelection },
  { id: 'duplicate-drag', group: 'Edit', label: 'Duplicate by dragging', gestures: ['Alt+Drag'] },
  { id: 'delete', group: 'Edit', label: 'Delete', keys: ['Delete', 'Backspace'], run: act.deleteSelection },
  {
    id: 'rename',
    group: 'Edit',
    label: 'Rename (several layers: all at once)',
    keys: ['Mod+R', 'F2'],
    when: hasSelection,
    run: (_e, s) => (s.selection.length > 1 ? setView({ dialog: 'rename' }) : act.rename()),
  },
  { id: 'replace', group: 'Edit', label: 'Find and replace text', keys: [MAC ? 'Mod+Alt+F' : 'Mod+H'], run: () => setView({ find: 'replace' }) },
  { id: 'opacity', group: 'Edit', label: 'Opacity (1 = 10%, 0 = 100%, two digits quickly)', keys: DIGITS, show: ['0…9'], repeat: true, when: hasSelection, run: (e) => act.opacityKey(Number(e.code.slice(-1))) },
  { id: 'hide', group: 'Edit', label: 'Show / hide', keys: ['Mod+Shift+H'], run: act.toggleVisibility },
  { id: 'lock', group: 'Edit', label: 'Lock / unlock', keys: ['Mod+Shift+L'], run: act.toggleLock },
  { id: 'unlock-all', group: 'Edit', label: 'Unlock all', keys: ['Mod+Shift+Alt+L'], run: act.unlockAll },
  { id: 'copy-png', group: 'Edit', label: 'Copy as PNG', keys: ['Mod+Shift+C'], when: hasSelection, run: act.copyAsPng },
  { id: 'copy-tailwind', group: 'Edit', label: 'Copy as Tailwind', keys: ['Alt+T'], when: hasSelection, run: () => void act.copyAsCode('tailwind') },
  { id: 'copy-react', group: 'Edit', label: 'Copy as React (inline styles)', keys: ['Alt+R'], when: hasSelection, run: () => void act.copyAsCode('inline-styles') },
  { id: 'copy-link', group: 'Edit', label: 'Copy link to the selection', keys: ['Mod+L'], run: act.copyLink },
  { id: 'export', group: 'Edit', label: 'Export', keys: ['Mod+Shift+E'], run: () => setState({ showExport: true }) },
  { id: 'save', group: 'Edit', label: 'Save (automatic)', keys: ['Mod+S'], run: () => act.notify('save', 'OpenPaper saves your changes automatically') },
  {
    id: 'home',
    group: 'Edit',
    label: 'Back to all files',
    keys: ['Mod+Shift+D'],
    run: () => {
      location.hash = '#/';
    },
  },

  // ---- Arrange ----
  { id: 'move-into', group: 'Arrange', label: 'Move into another frame / keep it in its own', gestures: ['Drag', 'Space while dragging'] },
  { id: 'no-snap', group: 'Arrange', label: 'Move or resize without snapping', gestures: ['Ctrl+Drag'] },
  {
    id: 'nudge',
    group: 'Arrange',
    label: 'Nudge (Shift: a bigger step); flex children change places',
    keys: ARROWS,
    show: ['Arrows', 'Shift+Arrows'],
    tolerate: ['Shift', 'Alt'],
    repeat: true,
    when: hasSelection,
    run: (e) => {
      const { dx, dy } = arrow(e, step(e));
      act.nudge(dx, dy);
    },
  },
  {
    id: 'resize-keys',
    group: 'Arrange',
    label: 'Resize (Shift: a bigger step)',
    keys: ARROWS.map((k) => `Mod+${k}`),
    show: ['Mod+Arrows'],
    tolerate: ['Shift'],
    repeat: true,
    when: hasSelection,
    run: (e) => {
      const { dx, dy } = arrow(e, step(e));
      act.resizeBy(dx, dy);
    },
  },
  { id: 'move-axis', group: 'Arrange', label: 'Move along one axis', gestures: ['Shift+Drag'] },
  { id: 'resize-center', group: 'Arrange', label: 'Resize from the center / keep proportions', gestures: ['Alt+Drag handle', 'Shift+Drag handle'] },
  { id: 'size-edge', group: 'Arrange', label: 'Fit an edge to the content / to the parent', gestures: ['Double-click edge', 'Alt+Double-click edge'] },
  { id: 'round-drag', group: 'Arrange', label: 'Round all corners / one corner', gestures: ['Drag corner dot', 'Alt+Drag corner dot'] },
  { id: 'draw-center', group: 'Arrange', label: 'Draw from the center / as a square / move while drawing', gestures: ['Alt+Draw', 'Shift+Draw', 'Space+Draw'] },
  { id: 'rotate-drag', group: 'Arrange', label: 'Rotate / in steps of 15°', gestures: ['Drag outside a corner', 'Shift+Drag'] },
  {
    id: 'rotate-keys',
    group: 'Arrange',
    label: 'Rotate by 1° (Shift: 15°)',
    keys: ['Mod+Alt+ArrowLeft', 'Mod+Alt+ArrowRight'],
    each: ['Rotate 1° left', 'Rotate 1° right'],
    tolerate: ['Shift'],
    repeat: true,
    when: hasSelection,
    run: (e) => arrange.rotateBy((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 15 : 1)),
  },
  { id: 'forward', group: 'Arrange', label: 'Bring forward', keys: ['Mod+]', 'Mod+Alt+ArrowDown'], repeat: true, run: () => act.reorder(1) },
  { id: 'backward', group: 'Arrange', label: 'Send backward', keys: ['Mod+[', 'Mod+Alt+ArrowUp'], repeat: true, run: () => act.reorder(-1) },
  { id: 'front', group: 'Arrange', label: 'Bring to front', keys: MAC ? [']', 'Mod+Alt+]'] : [']', 'Mod+Shift+]', 'Mod+Alt+]'], run: () => act.reorder('front') },
  { id: 'back', group: 'Arrange', label: 'Send to back', keys: MAC ? ['[', 'Mod+Alt+['] : ['[', 'Mod+Shift+[', 'Mod+Alt+['], run: () => act.reorder('back') },
  { id: 'group', group: 'Arrange', label: 'Group', keys: ['Mod+G'], when: hasSelection, run: () => void act.wrap('Group') },
  { id: 'wrap-frame', group: 'Arrange', label: 'Wrap in frame', keys: ['Mod+Alt+G', 'Shift+F'], when: hasSelection, run: () => void act.wrap('Frame') },
  { id: 'ungroup', group: 'Arrange', label: 'Ungroup', keys: ['Mod+Shift+G', 'Mod+Backspace'], when: hasSelection, run: () => void act.ungroup() },
  { id: 'create-component', group: 'Arrange', label: 'Create component', keys: ['Mod+Alt+K'], when: hasSelection, run: () => void createComponent() },
  { id: 'detach-instance', group: 'Arrange', label: 'Detach instance', keys: ['Mod+Alt+B'], when: hasSelection, run: () => void detachInstances() },
  { id: 'add-flex', group: 'Arrange', label: 'Add flex layout (wraps when already flex)', keys: ['Shift+A'], when: hasSelection, run: () => void act.addFlex() },
  { id: 'remove-flex', group: 'Arrange', label: 'Remove flex layout', keys: ['Alt+Shift+A'], when: hasSelection, run: act.removeFlex },
  { id: 'align-left', group: 'Arrange', label: 'Align left', keys: ['Alt+A'], when: hasSelection, run: () => act.align('left') },
  { id: 'align-right', group: 'Arrange', label: 'Align right', keys: ['Alt+D'], when: hasSelection, run: () => act.align('right') },
  { id: 'align-top', group: 'Arrange', label: 'Align top', keys: ['Alt+W'], when: hasSelection, run: () => act.align('top') },
  { id: 'align-bottom', group: 'Arrange', label: 'Align bottom', keys: ['Alt+S'], when: hasSelection, run: () => act.align('bottom') },
  { id: 'align-center-x', group: 'Arrange', label: 'Align horizontal centers', keys: ['Alt+H', 'Alt+Shift+S'], when: hasSelection, run: () => act.align('centerX') },
  { id: 'align-center-y', group: 'Arrange', label: 'Align vertical centers', keys: ['Alt+V', 'Alt+Shift+W'], when: hasSelection, run: () => act.align('centerY') },
  { id: 'distribute-x', group: 'Arrange', label: 'Distribute horizontally', keys: [MAC ? 'Ctrl+Alt+H' : 'Alt+Shift+H'], when: hasSelection, run: () => act.distribute('x') },
  { id: 'distribute-y', group: 'Arrange', label: 'Distribute vertically', keys: [MAC ? 'Ctrl+Alt+V' : 'Alt+Shift+V'], when: hasSelection, run: () => act.distribute('y') },
  { id: 'tidy', group: 'Arrange', label: 'Tidy up: even gaps, or a grid', keys: [MAC ? 'Ctrl+Alt+T' : 'Mod+Alt+Shift+T'], when: hasSelection, run: arrange.tidyUp },
  { id: 'repeat-grid', group: 'Arrange', label: 'Repeat in a grid', keys: ['Alt+G'], when: hasSelection, run: () => setView({ dialog: 'repeat' }) },
  { id: 'mask', group: 'Arrange', label: 'Use the bottom layer as a mask', keys: [MAC ? 'Ctrl+Mod+M' : 'Mod+Alt+M'], when: hasSelection, run: () => void arrange.mask() },
  { id: 'union', group: 'Arrange', label: 'Union: join shapes into one', keys: ['Mod+Alt+U'], when: hasSelection, run: () => void shape.combine('union') },
  { id: 'subtract', group: 'Arrange', label: 'Subtract: cut the shapes on top out of the bottom one', keys: ['Mod+Alt+S'], when: hasSelection, run: () => void shape.combine('subtract') },
  { id: 'intersect', group: 'Arrange', label: 'Intersect: keep where shapes overlap', keys: ['Mod+Alt+I'], when: hasSelection, run: () => void shape.combine('intersect') },
  { id: 'exclude', group: 'Arrange', label: 'Exclude: keep where shapes don’t overlap', keys: ['Mod+Alt+X'], when: hasSelection, run: () => void shape.combine('exclude') },
  { id: 'flatten', group: 'Arrange', label: 'Flatten into one vector', keys: ['Mod+E'], when: hasSelection, run: () => void shape.flatten() },
  { id: 'flip-x', group: 'Arrange', label: 'Flip horizontal', keys: ['Shift+H'], when: hasSelection, run: () => act.flip('x') },
  { id: 'flip-y', group: 'Arrange', label: 'Flip vertical', keys: ['Shift+V'], when: hasSelection, run: () => act.flip('y') },
  { id: 'resize-fit', group: 'Arrange', label: 'Resize to fit content', keys: ['Mod+Alt+Shift+R'], when: hasSelection, run: () => act.resizeToFit() },
  { id: 'resize-fill', group: 'Arrange', label: 'Resize to fill the parent', keys: ['Mod+Alt+Shift+F'], when: hasSelection, run: () => act.resizeToFill() },
  { id: 'clip', group: 'Arrange', label: 'Clip content', keys: ['Alt+C'], when: hasSelection, run: act.toggleClip },
  { id: 'swap-fill', group: 'Arrange', label: 'Swap fill and border', keys: ['Shift+X'], when: hasSelection, run: act.swapFillAndStroke },
  { id: 'remove-fill', group: 'Arrange', label: 'Remove fill', keys: ['Alt+/'], when: hasSelection, run: () => arrange.removePaint('fill') },
  { id: 'remove-border', group: 'Arrange', label: 'Remove border', keys: ['Shift+/'], when: hasSelection, run: () => arrange.removePaint('border') },

  // ---- Text ----
  { id: 'bold', group: 'Text', label: 'Bold', keys: ['Mod+B'], when: hasSelection, run: act.toggleBold },
  { id: 'italic', group: 'Text', label: 'Italic', keys: ['Mod+I'], when: hasSelection, run: act.toggleItalic },
  { id: 'underline', group: 'Text', label: 'Underline', keys: ['Mod+U'], when: hasSelection, run: () => act.toggleDecoration('underline') },
  { id: 'strikethrough', group: 'Text', label: 'Strikethrough', keys: ['Mod+Shift+X'], when: hasSelection, run: () => act.toggleDecoration('line-through') },
  { id: 'text-left', group: 'Text', label: 'Align text left', keys: ['Mod+Alt+L'], when: hasSelection, run: () => act.alignText('left') },
  { id: 'text-center', group: 'Text', label: 'Align text center', keys: ['Mod+Alt+T'], when: hasSelection, run: () => act.alignText('center') },
  { id: 'text-right', group: 'Text', label: 'Align text right', keys: ['Mod+Alt+R'], when: hasSelection, run: () => act.alignText('right') },
  { id: 'text-justify', group: 'Text', label: 'Justify text', keys: ['Mod+Alt+J'], when: hasSelection, run: () => act.alignText('justify') },
  { id: 'bulleted-list', group: 'Text', label: 'Bulleted list', keys: ['Mod+Shift+8'], when: hasSelection, run: () => act.toggleTextList('bullet') },
  { id: 'numbered-list', group: 'Text', label: 'Numbered list', keys: ['Mod+Shift+7'], when: hasSelection, run: () => act.toggleTextList('number') },
  { id: 'list-start', group: 'Text', label: 'Start a list, at the beginning of a line', gestures: ['- Space', '1. Space'] },
  { id: 'list-level', group: 'Text', label: 'List item one level deeper / back', gestures: ['Tab', 'Shift+Tab'] },
  { id: 'list-line', group: 'Text', label: 'New line in the same list item', gestures: ['Shift+Enter'] },
  { id: 'font-size', group: 'Text', label: 'Font size − / +', keys: ['Mod+Shift+,', 'Mod+Shift+.'], each: ['Smaller text', 'Bigger text'], repeat: true, when: hasSelection, run: (e) => act.textStep('fontSize', up(e)) },
  { id: 'font-weight', group: 'Text', label: 'Font weight − / +', keys: ['Mod+Alt+,', 'Mod+Alt+.'], each: ['Lighter font weight', 'Bolder font weight'], repeat: true, when: hasSelection, run: (e) => act.textStep('fontWeight', up(e)) },
  { id: 'line-height', group: 'Text', label: 'Line height − / +', keys: ['Alt+Shift+,', 'Alt+Shift+.'], each: ['Less line height', 'More line height'], repeat: true, when: hasSelection, run: (e) => act.textStep('lineHeight', up(e)) },
  { id: 'letter-spacing', group: 'Text', label: 'Letter spacing − / +', keys: ['Alt+,', 'Alt+.'], each: ['Less letter spacing', 'More letter spacing'], repeat: true, when: hasSelection, run: (e) => act.textStep('letterSpacing', up(e)) },
];

/** A modal dialog is up (ours, or any other `.op-dialog-backdrop` / aria-modal dialog). */
function dialogOpen(s: EditorState): boolean {
  const v = getView();
  if (v.palette || v.dialog || v.menu || v.present) return true;
  return s.showExport || s.showSettings || !!s.figmaPrompt || s.showShortcuts || !!document.querySelector('.op-dialog-backdrop, [aria-modal="true"]');
}

/** Keys that change what a drag in progress does. */
const GESTURE_KEYS = new Set(['Shift', 'Alt', 'Control', 'Meta']);

/** Spring-loaded shortcuts waiting for their key to come up (keyed by e.code). */
const releases = new Map<string, () => void>();

function releaseAll() {
  for (const release of releases.values()) release();
  releases.clear();
  pressed.clear();
}

export function useShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      pressed.add(e.code);
      if (e.isComposing) return;
      // Modifiers reshape a drag in progress (axis lock, duplicate, resize from the center, no snapping).
      if (GESTURE_KEYS.has(e.key)) refreshGesture(e);
      if (isTyping(e)) return;
      const s = getState();
      if (!s.doc || s.editingTextId) return;
      if (e.key === 'Alt') e.preventDefault(); // a lone Alt focuses the browser menu on Windows
      const dialog = dialogOpen(s);
      for (const sc of SHORTCUTS) {
        if (!sc.run || !sc.keys || (dialog && !sc.global)) continue;
        if (!sc.keys.some((k) => matchBinding(k, e, MAC, sc.tolerate))) continue;
        if (sc.when && !sc.when(s)) continue;
        if (s.preview && changesDesign(sc)) {
          e.preventDefault();
          refuseReadOnly();
          return;
        }
        if (e.repeat && !sc.repeat) {
          if (!sc.native) e.preventDefault();
          return;
        }
        const result = sc.run(e, s);
        if (result === false) continue;
        if (!sc.native) e.preventDefault();
        if (typeof result === 'function') {
          releases.get(e.code)?.();
          releases.set(e.code, result);
        }
        // Keys must not also activate a focused button or checkbox.
        const focused = document.activeElement as HTMLElement | null;
        if (focused && focused !== document.body && !focused.closest('.op-dialog-backdrop')) focused.blur?.();
        return;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      pressed.delete(e.code);
      if (GESTURE_KEYS.has(e.key)) refreshGesture(e);
      const release = releases.get(e.code);
      if (release) {
        releases.delete(e.code);
        release();
      }
      if (e.key === 'Alt') {
        setModes({ alt: false });
        if (!isTyping(e)) e.preventDefault();
      }
    };
    // Keys released while the window is in the background never send keyup.
    const onBlur = () => {
      releaseAll();
      cancelGesture();
      resetModes();
    };
    const onVisibility = () => document.visibilityState === 'hidden' && onBlur();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      onBlur();
    };
  }, []);
}
