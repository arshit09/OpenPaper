import { describe, expect, it } from 'vitest';
import type { ResourceInfo } from '@openpaper/core';
import { canMove, destinationsFor } from './destinations.ts';

const make = (type: 'file' | 'folder', name: string, parentId: string | null = null, archived = false): ResourceInfo => ({
  id: name,
  type,
  name,
  parentId,
  createdAt: '',
  updatedAt: '',
  ...(archived ? { archivedAt: '2026-01-01' } : {}),
});
const brand = make('folder', 'Brand');
const web = make('folder', 'Web', 'Brand');
const app = make('folder', 'App');
const old = make('folder', 'Old', null, true);
const loose = make('file', 'Loose');
const landing = make('file', 'Landing', 'Web');
const all = [web, brand, app, old, loose, landing];
const listed = (item: ResourceInfo, resources = all) => destinationsFor(item, resources).map((d) => `${'  '.repeat(d.depth)}${d.folder.name}`);

describe('where a file or folder can move', () => {
  it('lists the folders as a tree, without archived ones', () => {
    expect(listed(loose)).toEqual(['App', 'Brand', '  Web']);
  });

  it('leaves out a folder being moved and what is inside it', () => {
    expect(listed(brand)).toEqual(['App']);
    expect(listed(web)).toEqual(['App', 'Brand']);
  });

  it('only offers to move what has somewhere to go', () => {
    expect(canMove(loose, all)).toBe(true);
    expect(canMove(landing, all)).toBe(true);
    expect(canMove(loose, [loose, old])).toBe(false);
    // The only folder there is can't go anywhere, whatever is inside it. A folder inside it can move out.
    expect(canMove(brand, [brand, web, old])).toBe(false);
    expect(canMove(web, [brand, web])).toBe(true);
  });
});
