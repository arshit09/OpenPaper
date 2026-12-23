import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { NodeRecord } from '@openpaper/core';
import { rulerStep } from './canvas/canvas-math.ts';
import { layersLike, matchingLayers } from './matching.ts';

describe('shortcuts', () => {
  let all: typeof import('./shortcuts.ts');
  beforeAll(async () => {
    // The registry reaches the store and the canvas, which look at the browser when they load.
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', hash: '' });
    vi.stubGlobal('navigator', { platform: 'Win32', userAgent: '' });
    const listens = { addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal('window', { ...listens, matchMedia: () => ({ matches: false, ...listens }) });
    vi.stubGlobal('document', { ...listens, documentElement: { dataset: {}, style: {} }, hasFocus: () => true, visibilityState: 'visible', querySelector: () => null });
    all = await import('./shortcuts.ts');
  });

  it('gives a key to one command at a time', () => {
    const { SHORTCUTS } = all;
    // Two may share one when they work in different states (Delete removes a picked guide, or else the layers).
    const clashes = SHORTCUTS.flatMap((a, i) => SHORTCUTS.slice(i + 1).filter((b) => a.when === b.when && a.keys?.some((k) => b.keys?.includes(k))).map((b) => `${a.id} / ${b.id}`));
    expect(clashes).toEqual([]);
  });

  it('names every command once', () => {
    const ids = all.SHORTCUTS.map((s) => s.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});

const node = (id: string, parentId: string | null, over: Partial<NodeRecord> = {}): NodeRecord =>
  ({ id, parentId, component: 'Rectangle', label: id, labelIsModified: true, styles: {}, children: [], isVisible: true, isLocked: false, ...over }) as NodeRecord;

/** Two artboards with a card each, and a stray layer. */
const nodes: Record<string, NodeRecord> = Object.fromEntries(
  [
    node('root', null, { component: 'PageRoot', children: ['A', 'B', 'stray'] }),
    node('A', 'root', { component: 'Frame', children: ['a1', 'a2'] }),
    node('a1', 'A', { component: 'Frame', label: 'Card', children: ['a1t'], styles: { backgroundColor: '#FFF' } }),
    node('a1t', 'a1', { component: 'Text', label: 'Title', styles: { fontSize: '16px', color: '#111' } }),
    node('a2', 'A', { label: 'Button', styles: { backgroundColor: '#f00' } }),
    node('B', 'root', { component: 'Frame', children: ['b1', 'b2'] }),
    node('b1', 'B', { component: 'Frame', label: 'Card', children: ['b1t'], styles: { backgroundColor: '#fff' } }),
    node('b1t', 'b1', { component: 'Text', label: 'Title', styles: { fontSize: '16px', color: '#222' } }),
    node('b2', 'B', { label: 'Button', isLocked: true, styles: { backgroundColor: '#f00' } }),
    node('stray', 'root', { label: 'Card', styles: { backgroundColor: '#FFF' } }),
  ].map((n) => [n.id, n])
);
const top = ['A', 'B', 'stray'];

describe('selecting layers like these', () => {
  it('finds the same layer in other artboards', () => {
    expect(matchingLayers(nodes, top, ['a1'])).toEqual(['a1', 'b1']);
    expect(matchingLayers(nodes, top, ['a1t'])).toEqual(['a1t', 'b1t']);
    // Locked layers stay out, and an artboard has no counterpart.
    expect(matchingLayers(nodes, top, ['a2'])).toEqual(['a2']);
    expect(matchingLayers(nodes, top, ['A'])).toEqual(['A']);
  });

  it('finds layers with the same look', () => {
    expect(layersLike(nodes, top, ['a1'], 'fill')).toEqual(['a1', 'b1', 'stray']);
    expect(layersLike(nodes, top, ['a1t'], 'text')).toEqual(['a1t', 'b1t']);
    expect(layersLike(nodes, top, ['a1t'], 'fill')).toEqual(['a1t']);
    expect(layersLike(nodes, top, ['a1'], 'shadow')).toEqual([]);
  });
});

describe('ruler ticks', () => {
  it('stay apart and on round numbers', () => {
    expect(rulerStep(1)).toBe(100);
    expect(rulerStep(0.62)).toBe(100);
    expect(rulerStep(0.1)).toBe(1000);
    expect(rulerStep(8)).toBe(10);
    expect(rulerStep(200)).toBe(1);
  });
});
