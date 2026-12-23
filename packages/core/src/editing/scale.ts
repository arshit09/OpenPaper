import { subtreeOf } from '../model/tree.ts';
import { OpError } from '../model/ops.ts';
import type { StyleMap } from '../styles/css.ts';
import type { Transaction } from '../model/transaction.ts';
import { applyStyles, type StyleInput } from './styles.ts';

/** Values whose px are not lengths of the design (names, files, timing). */
const NOT_LENGTHS = new Set(['fontFamily', 'animation', 'animationName', 'transition', 'content']);

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Every `px` length in a style value times `factor`; `url(…)` stays as it is. */
export function scaleValue(value: string, factor: number): string {
  return value
    .split(/(url\((?:"[^"]*"|'[^']*'|[^)]*)\))/i)
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w.#-])(-?(?:\d+\.?\d*|\.\d+))px\b/g, (_m, before: string, n: string) => `${before}${round(Number(n) * factor)}px`)))
    .join('');
}

export function scaleStyles(styles: StyleMap, factor: number): StyleMap {
  const out: StyleMap = {};
  for (const [k, v] of Object.entries(styles)) if (v !== undefined) out[k] = NOT_LENGTHS.has(k) ? v : scaleValue(String(v), factor);
  return out;
}

/**
 * Scale a layer with everything in it, as the Scale tool does: sizes, positions, text, borders, radii, gaps and
 * shadows. `styles` (its new left/top, say) go on the layer itself afterwards. Guides in it scale too.
 */
export function scaleLayer(tx: Transaction, id: string, factor: number, styles?: StyleInput): void {
  const node = tx.getNode(id);
  if (!node) throw new OpError(`Node not found: ${id}`);
  if (node.component === 'PageRoot') throw new OpError('Cannot scale a page root node');
  if (!Number.isFinite(factor) || factor <= 0) throw new OpError('The scale must be more than 0');
  const { left, top, right, bottom } = node.styles;
  for (const n of subtreeOf(tx, id)) {
    tx.updateNode(n.id, (r) => {
      r.styles = scaleStyles(r.styles, factor);
      if (r.textRuns) r.textRuns = r.textRuns.map((run) => (run.styles ? { ...run, styles: scaleStyles(run.styles, factor) } : run));
      if (r.layoutGuides) {
        r.layoutGuides = r.layoutGuides.map((g) =>
          g.type === 'grid' ? { ...g, size: Math.max(1, round(g.size * factor)) } : { ...g, gutter: round(g.gutter * factor), margin: round(g.margin * factor) }
        );
      }
    });
  }
  // The layer itself stays where it is unless told otherwise.
  tx.updateNode(id, (r) => {
    for (const [k, v] of Object.entries({ left, top, right, bottom })) {
      if (v === undefined) delete r.styles[k];
      else r.styles[k] = v;
    }
  });
  if (styles) applyStyles(tx, id, styles);
}
