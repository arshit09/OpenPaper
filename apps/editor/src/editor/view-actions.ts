/** Operations on what is drawn over and around the design: guides, layout guides, focus. */
import type { RulerGuides } from '@openpaper/core';
import { getState, isReadOnly } from '../state/store.ts';
import { command, refuseReadOnly } from '../sync/session.ts';
import { notify } from './actions.ts';
import { getView, setView } from './view-prefs.ts';

export function pageGuides(): RulerGuides {
  const s = getState();
  return (s.doc && s.pageId && s.doc.pages[s.pageId]?.guides) || { x: [], y: [] };
}

/** Put a guide at a place, taking it from another one (`from` null: a new one; `to` null: it goes). */
export function setGuide(axis: 'x' | 'y', from: number | null, to: number | null) {
  const { pageId } = getState();
  if (!pageId || from === to) return;
  const guides = pageGuides();
  const list = guides[axis].filter((g) => g !== from);
  if (to !== null) list.push(to);
  void command({ type: 'updatePage', pageId, guides: { ...guides, [axis]: list } });
}

export function deleteGuide() {
  const { guide } = getView();
  if (!guide) return;
  if (isReadOnly()) return void refuseReadOnly();
  setView({ guide: null });
  setGuide(guide.axis, guide.at, null);
}

export function clearGuides() {
  const { pageId } = getState();
  const guides = pageGuides();
  if (!guides.x.length && !guides.y.length) return notify('guides', 'This page has no guides');
  setView({ guide: null });
  if (pageId) void command({ type: 'updatePage', pageId, guides: null });
}

/** Alt+F: only the selected layers stay visible; again, everything is back. */
export function toggleFocus() {
  if (getView().focus) return setView({ focus: null });
  const { selection } = getState();
  if (!selection.length) return notify('focus', 'Select what you want to focus on first');
  setView({ focus: selection });
}
