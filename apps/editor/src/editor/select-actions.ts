/** Selecting layers by what they have in common with the selected ones. */
import { getState, setState } from '../state/store.ts';
import { notify } from './actions.ts';
import { onCanvas } from './canvas/geometry.ts';
import { layersLike, matchingLayers, type Likeness } from './matching.ts';

function page() {
  const s = getState();
  const rootId = s.doc && s.pageId ? s.doc.pages[s.pageId]?.rootId : undefined;
  if (!rootId) return null;
  const top = onCanvas(s.doc!, s.doc!.nodes[rootId]?.children ?? []).filter((id) => !s.doc!.nodes[id]?.isSection);
  return { nodes: s.doc!.nodes, top, selection: s.selection };
}

const layers = (n: number) => `${n} layer${n === 1 ? '' : 's'}`;

/** Ctrl+Alt+A: the layers that play the same part in the other artboards. */
export function selectMatching() {
  const p = page();
  if (!p) return;
  const ids = matchingLayers(p.nodes, p.top, p.selection);
  if (ids.length === p.selection.length) return notify('select', 'No other artboard has a layer with this name in the same place');
  setState({ selection: ids });
  notify('select', `Selected ${layers(ids.length)}`);
}

const NAMES: Record<Likeness, string> = { fill: 'fill', border: 'border', text: 'text style', shadow: 'shadow', kind: 'kind' };

/** Every layer on the page with the same fill, border, text style, shadow or kind. */
export function selectLike(by: Likeness) {
  const p = page();
  if (!p) return;
  const ids = layersLike(p.nodes, p.top, p.selection, by);
  if (!ids.length) return notify('select', `The selection has no ${NAMES[by]} to compare`);
  setState({ selection: ids });
  notify('select', `Selected ${layers(ids.length)} with this ${NAMES[by]}`);
}
