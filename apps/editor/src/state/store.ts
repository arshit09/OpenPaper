import { create } from 'zustand';
import {
  applyPatch,
  pageIdOfNode,
  readerOf,
  type ActivityEntry,
  type AgentChatItem,
  type AgentConfigInfo,
  type AgentHarnessInfo,
  type AgentPresence,
  type AgentUsage,
  type NodeRecord,
  type PaperDocument,
  type ResourceInfo,
  type SavedPageView,
  type ShaderProps,
  type SpeechStatus,
  type VcsCommit,
  type VcsStatus,
} from '@openpaper/core';
import type { ConnectionState } from '../sync/client.ts';

export type Tool = 'select' | 'hand' | 'scale' | 'frame' | 'section' | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'polygon' | 'star' | 'text' | 'pen' | 'pencil' | 'comment';

/** Move and Scale both pick and drag layers; they differ in what the handles do. */
export const picksLayers = (tool: Tool) => tool === 'select' || tool === 'scale';

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export type LeftTab = 'layers' | 'tokens' | 'components';
export type RightTab = 'design' | 'code' | 'comments' | 'agents' | 'version';

export interface Toast {
  id: number;
  text: string;
}

/** A question answered with a short text (ui/AskDialog.tsx): the field starts with `value`, selected. */
export interface TextQuestion {
  title: string;
  label: string;
  value: string;
  /** The button that answers it. */
  submit: string;
}

/** A question answered by going ahead or not (ui/AskDialog.tsx). */
export interface ConfirmQuestion {
  title: string;
  message: string;
  /** The button that goes ahead, named after what it does. */
  submit: string;
  /** The button that doesn't ("Cancel" unless given). */
  cancel?: string;
  /** It deletes or undoes something: the button is red, and the keyboard starts on the other one. */
  danger?: boolean;
}

/** An older version of the open file, shown read-only in place of the live one. */
export interface VersionPreview {
  commit: VcsCommit;
  /** The live document meanwhile: server patches keep it current for when the preview ends. */
  live: { doc: PaperDocument; version: number };
}

/** Live, uncommitted overrides while a gesture is in progress (drag, resize). */
export type TransientStyles = Record<string, Record<string, string>>;

export interface EditorState {
  connection: ConnectionState;
  resources: ResourceInfo[];

  doc: PaperDocument | null;
  version: number;
  pageId: string | null;
  selection: string[];
  hoverId: string | null;
  editingTextId: string | null;
  tool: Tool;
  cameras: Record<string, Camera>;
  /**
   * How the open file's other pages were left: the layers selected on each (put back when the page is
   * shown again) and, for pages not shown yet in this tab, the camera the server remembered.
   */
  pageViews: Record<string, SavedPageView>;
  transient: TransientStyles;
  /** A vector layer whose points are being changed: drawn like this until the server has the change. */
  vectorDraft: { id: string; svg: string } | null;

  agents: AgentPresence[];
  activity: ActivityEntry[];

  leftTab: LeftTab;
  rightTab: RightTab;
  /** Settings, where agents are connected and disconnected. */
  showSettings: boolean;
  showExport: boolean;
  /** The file or folder whose design system is being edited. */
  designSystemFor: string | null;
  /** The question on screen, waiting for its answer (null: cancelled). */
  asking: { id: number; question: TextQuestion | ConfirmQuestion; answer: (text: string | null) => void } | null;
  toasts: Toast[];
  focusedThreadId: string | null;
  /** An agent opened another file; the editor offers to switch to it. */
  agentOpened: { fileId: string; pageId: string | null; agentName: string } | null;
  /** A file being opened: the loader covers the editor until its frames are on screen, then clears it. */
  opening: { fileId: string } | null;
  /** A comment being written (placed with the comment tool). */
  pendingComment: { nodeId: string | null; world: { x: number; y: number } } | null;
  /** Built-in agent chat for the open file or live site (`key`: file id, or `site:<id>`). */
  agentChat: { key: string | null; items: AgentChatItem[]; running: boolean; usage: AgentUsage | null; open: boolean };
  /** What runs the built-in agent and what's installed (null until first asked). */
  agentConfig: AgentConfigInfo | null;
  /** Every agent OpenPaper can connect to and whether it is (null until first asked). */
  harnesses: AgentHarnessInfo[] | null;
  /** The ask-the-agent prompt beside the canvas selection is expanded (Mod+K or its button). */
  selectionPrompt: boolean;
  /** Local speech-to-text engine (null until first asked). */
  speech: SpeechStatus | null;
  /** Shader picker popup. */
  showShaders: boolean;
  /** Uncommitted shader params while a control is being dragged (node id → props). */
  shaderPreview: Record<string, ShaderProps>;
  /** Pending question for a Figma paste with images and no Figma token. */
  figmaPrompt: { images: number; resolve: (choice: 'with-images' | 'without-images' | 'cancel') => void } | null;
  /** Keyboard shortcuts help dialog. */
  showShortcuts: boolean;
  /** Show/hide UI (`.` or Ctrl+\): only the canvas stays. */
  uiHidden: boolean;
  /** Side panels collapsed (Shift+\): the top bar stays. */
  panelsCollapsed: boolean;
  /** Comment pins hidden on the canvas (Shift+C). */
  commentsHidden: boolean;
  /** The design's own motion (CSS animations, video, Lottie, embeds, shaders) is held still (Alt+P). */
  animationsPaused: boolean;
  /** Bumped to play every animation again from its start. */
  animationEpoch: number;
  /** An older version shown read-only (`doc` is that version; nothing can be changed). */
  preview: VersionPreview | null;
  /** The open file's version control (null until asked). */
  vcs: VcsStatus | null;
  /** Bumped when the server says the open file's version control changed. */
  vcsEpoch: number;
}

const MOTION_KEY = 'openpaper.animations';

/** Saved choice, else still when the system asks for reduced motion. */
function initialPaused(): boolean {
  try {
    const saved = localStorage.getItem(MOTION_KEY);
    if (saved === 'paused' || saved === 'playing') return saved === 'paused';
  } catch {
    // storage unavailable
  }
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const useEditor = create<EditorState>(() => ({
  connection: 'connecting',
  resources: [],
  doc: null,
  version: 0,
  pageId: null,
  selection: [],
  hoverId: null,
  editingTextId: null,
  tool: 'select',
  cameras: {},
  pageViews: {},
  transient: {},
  vectorDraft: null,
  agents: [],
  activity: [],
  leftTab: 'layers',
  rightTab: 'design',
  showSettings: false,
  showExport: false,
  designSystemFor: null,
  asking: null,
  toasts: [],
  focusedThreadId: null,
  agentOpened: null,
  opening: null,
  pendingComment: null,
  agentChat: { key: null, items: [], running: false, usage: null, open: false },
  agentConfig: null,
  harnesses: null,
  selectionPrompt: false,
  speech: null,
  showShaders: false,
  shaderPreview: {},
  figmaPrompt: null,
  showShortcuts: false,
  uiHidden: false,
  panelsCollapsed: false,
  commentsHidden: false,
  animationsPaused: initialPaused(),
  animationEpoch: 0,
  preview: null,
  vcs: null,
  vcsEpoch: 0,
}));

export const getState = useEditor.getState;
export const setState = useEditor.setState;

// ---- per-layer subscriptions ------------------------------------------------

/**
 * Canvas layers listen here instead of to the whole store. A store subscription runs on every
 * update (each pan step, hover, streamed agent token), and with a few selectors per layer a large
 * page ran tens of thousands of them per update. Here a layer is told only when something it
 * renders from changed: its record, its parent's (the layout it sits in), its drag preview, the
 * points being dragged in it, or whether its text is being edited.
 */
const layerListeners = new Map<string, Set<() => void>>();
let layerUnsubscribe: (() => void) | null = null;

export function subscribeLayer(id: string, listener: () => void): () => void {
  let set = layerListeners.get(id);
  if (!set) layerListeners.set(id, (set = new Set()));
  set.add(listener);
  layerUnsubscribe ??= useEditor.subscribe(notifyLayers);
  return () => {
    set.delete(listener);
    if (!set.size && layerListeners.get(id) === set) layerListeners.delete(id);
    if (!layerListeners.size && layerUnsubscribe) {
      layerUnsubscribe();
      layerUnsubscribe = null;
    }
  };
}

function notifyLayers(s: EditorState, prev: EditorState): void {
  const nodes = s.doc?.nodes;
  const before = prev.doc?.nodes;
  const nodesChanged = nodes !== before;
  const transientChanged = s.transient !== prev.transient;
  const editingChanged = s.editingTextId !== prev.editingTextId;
  const draftChanged = s.vectorDraft !== prev.vectorDraft;
  if (!nodesChanged && !transientChanged && !editingChanged && !draftChanged) return;
  const due: Array<Set<() => void>> = [];
  for (const [id, set] of layerListeners) {
    let changed = false;
    if (nodesChanged) {
      const node = nodes?.[id];
      const parentId = node?.parentId ?? before?.[id]?.parentId;
      changed = node !== before?.[id] || (!!parentId && nodes?.[parentId] !== before?.[parentId]);
    }
    if (!changed && transientChanged) changed = s.transient[id] !== prev.transient[id];
    if (!changed && editingChanged) changed = s.editingTextId === id || prev.editingTextId === id;
    if (!changed && draftChanged) changed = s.vectorDraft?.id === id || prev.vectorDraft?.id === id;
    if (changed) due.push(set);
  }
  // Collected first: a listener may re-render and (un)subscribe layers while this runs.
  for (const set of due) for (const listener of [...set]) listener();
}

export function getNode(id: string | null | undefined): NodeRecord | undefined {
  if (!id) return undefined;
  return getState().doc?.nodes[id];
}

export function camera(pageId: string | null = getState().pageId): Camera {
  return (pageId && getState().cameras[pageId]) || { x: 0, y: 0, zoom: 1 };
}

export function setCamera(next: Camera, pageId = getState().pageId) {
  if (!pageId) return;
  const zoom = Math.min(256, Math.max(0.02, next.zoom));
  setState((s) => ({ cameras: { ...s.cameras, [pageId]: { ...next, zoom } } }));
}

/** The ids among `ids` that are layers on that page (ones since deleted or moved to another page drop out). */
export function selectionOnPage(doc: PaperDocument, pageId: string | null, ids: readonly string[] | undefined): string[] {
  if (!pageId || !ids?.length) return [];
  const reader = readerOf(doc);
  return ids.filter((id) => doc.nodes[id] && doc.nodes[id].component !== 'PageRoot' && pageIdOfNode(reader, id) === pageId);
}

/** Show another page of the open file, with the layers that were selected on it when it was left. */
export function showPage(pageId: string) {
  setState((s) => {
    if (pageId === s.pageId) return {};
    const pageViews = s.pageId ? { ...s.pageViews, [s.pageId]: { ...s.pageViews[s.pageId], selection: s.selection } } : s.pageViews;
    const selection = s.doc ? selectionOnPage(s.doc, pageId, pageViews[pageId]?.selection) : [];
    return { pageId, pageViews, selection, hoverId: null };
  });
}

/**
 * Show `doc`. `opened`: the file is being opened, on this page (else its first) with these pages'
 * remembered views: the page's selection comes back now, and its camera when the canvas first shows it.
 */
export function setDocument(doc: PaperDocument, version: number, opened?: { pageId: string | null; pageViews: Record<string, SavedPageView> }) {
  setState((s) => {
    const wanted = opened ? opened.pageId : s.pageId;
    const pageId = wanted && doc.pages[wanted] ? wanted : (doc.pageList.find((p) => p.type === 'page')?.id ?? null);
    if (!opened) {
      const selection = s.doc?.id === doc.id ? s.selection.filter((id) => doc.nodes[id]) : [];
      return { doc, version, pageId, selection, transient: {}, editingTextId: null };
    }
    // A remembered camera wins over one from an earlier visit in this tab: it is that visit's last
    // report, or newer from another editor.
    const cameras = { ...s.cameras };
    for (const [id, page] of Object.entries(opened.pageViews)) if (page.viewport) delete cameras[id];
    const selection = selectionOnPage(doc, pageId, opened.pageViews[pageId ?? '']?.selection);
    return { doc, version, pageId, selection, pageViews: opened.pageViews, cameras, hoverId: null, transient: {}, editingTextId: null };
  });
}

/** Showing an older version: nothing may change the document. */
export function isReadOnly(): boolean {
  return getState().preview !== null;
}

/** Apply a server patch to the open document. */
export function applyServerPatch(fileId: string, version: number, patch: Parameters<typeof applyPatch>[1]) {
  setState((s) => {
    if (!s.doc || s.doc.id !== fileId) return s;
    // An older version is on screen: the live document underneath takes the change.
    if (s.preview) return { preview: { ...s.preview, live: { doc: applyPatch(s.preview.live.doc, patch), version } } };
    const doc = applyPatch(s.doc, patch);
    const removed = new Set(patch.nodes?.remove ?? []);
    const selection = removed.size ? s.selection.filter((id) => !removed.has(id) && doc.nodes[id]) : s.selection;
    let pageId = s.pageId;
    if (pageId && !doc.pages[pageId]) pageId = doc.pageList.find((p) => p.type === 'page')?.id ?? null;
    // Drop transient overrides for nodes the server just confirmed.
    let transient = s.transient;
    if (patch.nodes?.upsert.length && Object.keys(transient).length) {
      transient = { ...transient };
      for (const n of patch.nodes.upsert) delete transient[n.id];
    }
    return {
      doc,
      version,
      selection,
      pageId,
      transient,
      editingTextId: s.editingTextId && doc.nodes[s.editingTextId] ? s.editingTextId : null,
      hoverId: s.hoverId && doc.nodes[s.hoverId] ? s.hoverId : null,
    };
  });
}

/** Pause or play the design's motion; playing starts every animation over. Remembered per browser. */
export function setAnimationsPaused(paused: boolean) {
  setState((s) => ({ animationsPaused: paused, animationEpoch: paused ? s.animationEpoch : s.animationEpoch + 1 }));
  try {
    localStorage.setItem(MOTION_KEY, paused ? 'paused' : 'playing');
  } catch {
    // storage unavailable
  }
}

/** Play every animation again from its start (and resume them when paused). */
export function replayAnimations() {
  if (getState().animationsPaused) setAnimationsPaused(false);
  else setState((s) => ({ animationEpoch: s.animationEpoch + 1 }));
}

let toastId = 1;
export function toast(text: string, ms = 2600) {
  const id = toastId++;
  setState((s) => ({ toasts: [...s.toasts, { id, text }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}
