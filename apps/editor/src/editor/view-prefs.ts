/** How the canvas is looked at: aids drawn over it, panels opened on it. Kept in this browser, never in the design. */
import { create } from 'zustand';
import type { Point } from './canvas/geometry.ts';

/** Remembered between visits. */
export interface ViewPrefs {
  /** Moving, resizing and drawing line up with other layers and guides. */
  snap: boolean;
  rulers: boolean;
  /** Columns, rows and grids set on frames. */
  layoutGuides: boolean;
  /** Pixel lines when zoomed in far enough. */
  pixelGrid: boolean;
  /** Layers drawn as outlines only. */
  outlines: boolean;
  /** Steps of the arrow keys, in px. */
  nudge: number;
  bigNudge: number;
}

export interface MenuRequest {
  /** Client position the menu opens at. */
  x: number;
  y: number;
  /** World point under it on the canvas (Paste here); null from the layer list. */
  world: Point | null;
}

export interface ViewState extends ViewPrefs {
  /** Focus mode: only these layers show. */
  focus: string[] | null;
  /** The ruler guide that was clicked (Delete removes it). */
  guide: { axis: 'x' | 'y'; at: number } | null;
  palette: boolean;
  menu: MenuRequest | null;
  find: 'find' | 'replace' | null;
  dialog: 'rename' | 'repeat' | null;
  /** Presenting: artboards in reading order and the one on screen. */
  present: { ids: string[]; index: number } | null;
  /** Bumped to fold the layer list up. */
  collapseEpoch: number;
}

const KEY = 'openpaper.view';
const DEFAULTS: ViewPrefs = { snap: true, rulers: false, layoutGuides: true, pixelGrid: true, outlines: false, nudge: 1, bigNudge: 10 };

/** Saved values that still have the right type. */
function saved(): Partial<ViewPrefs> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(DEFAULTS).flatMap(([k, d]) => (typeof raw[k] === typeof d ? [[k, raw[k]]] : []))) as Partial<ViewPrefs>;
  } catch {
    return {};
  }
}

export const useView = create<ViewState>(() => ({
  ...DEFAULTS,
  ...saved(),
  focus: null,
  guide: null,
  palette: false,
  menu: null,
  find: null,
  dialog: null,
  present: null,
  collapseEpoch: 0,
}));

export const getView = useView.getState;
export const setView = useView.setState;

export function setPrefs(patch: Partial<ViewPrefs>) {
  setView(patch);
  const s = getView();
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof ViewPrefs]]))));
  } catch {
    // storage unavailable
  }
}

/** Something is open that belongs to the file on screen: it goes when another file or page is shown. */
export function resetView() {
  const s = getView();
  if (s.focus || s.guide || s.palette || s.menu || s.find || s.dialog || s.present) setView({ focus: null, guide: null, palette: false, menu: null, find: null, dialog: null, present: null });
}
