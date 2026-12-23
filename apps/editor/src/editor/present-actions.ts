/** Presenting artboards full screen, on the live canvas: everything else is hidden and the camera follows. */
import { getState, setCamera, setState, camera, type Camera } from '../state/store.ts';
import { artboards, notify } from './actions.ts';
import { viewportRect, worldRectOf } from './canvas/geometry.ts';
import { getView, setView } from './view-prefs.ts';

/** How things were, to put back afterwards. */
let before: { pageId: string; camera: Camera; uiHidden: boolean; selection: string[]; fullscreen: boolean } | null = null;

/** Ctrl+Alt+Enter: starts with the selected artboard, else the first one. */
export function presentArtboards() {
  const s = getState();
  const boards = artboards();
  if (!s.doc || !s.pageId || !boards.length) return notify('present', 'Draw an artboard first');
  let id: string | null | undefined = s.selection[0];
  while (id && !boards.some((b) => b.id === id)) id = s.doc.nodes[id]?.parentId;
  before = { pageId: s.pageId, camera: camera(), uiHidden: s.uiHidden, selection: s.selection, fullscreen: !document.fullscreenElement };
  setState({ uiHidden: true, selection: [], hoverId: null, tool: 'select', editingTextId: null });
  setView({ present: { ids: boards.map((b) => b.id), index: Math.max(0, boards.findIndex((b) => b.id === id)) }, focus: null });
  // Full screen when the browser allows it; the window otherwise.
  if (before.fullscreen) void document.documentElement.requestFullscreen?.().catch(() => {});
}

export function stopPresenting() {
  const { present } = getView();
  if (!present) return;
  setView({ present: null });
  if (before) {
    setState({ uiHidden: before.uiHidden, selection: before.selection.filter((id) => getState().doc?.nodes[id]) });
    setCamera(before.camera, before.pageId);
    if (before.fullscreen && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
  }
  before = null;
}

export function presentStep(by: number) {
  const { present } = getView();
  if (!present) return;
  const index = Math.min(present.ids.length - 1, Math.max(0, present.index + by));
  if (index !== present.index) setView({ present: { ...present, index } });
}

/** The artboard on screen: as wide as fits (never enlarged), from its top when it is taller than the screen. */
export function fitPresented() {
  const { present } = getView();
  const rect = present && worldRectOf(present.ids[present.index]!);
  if (!rect || !rect.width) return;
  const vr = viewportRect();
  const zoom = Math.min(1, vr.width / rect.width);
  setCamera({ zoom, x: (vr.width - rect.width * zoom) / 2 - rect.x * zoom, y: Math.max(0, (vr.height - rect.height * zoom) / 2) - rect.y * zoom });
}

/** Scroll an artboard taller than the screen. */
export function scrollPresented(dy: number) {
  const { present } = getView();
  const rect = present && worldRectOf(present.ids[present.index]!);
  if (!rect) return;
  const cam = camera();
  const vr = viewportRect();
  const spare = rect.height * cam.zoom - vr.height;
  if (spare <= 0) return;
  const top = -rect.y * cam.zoom;
  setCamera({ ...cam, y: Math.min(top, Math.max(top - spare, cam.y - dy)) });
}
