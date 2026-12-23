import type { ResourceInfo } from '@openpaper/core';

export interface Destination {
  folder: ResourceInfo;
  /** How many folders it is inside. */
  depth: number;
}

/** The folders something can move into, each under the one it's in. A folder can't move into itself or a folder inside it. */
export function destinationsFor(item: ResourceInfo, resources: readonly ResourceInfo[]): Destination[] {
  const folders = resources.filter((r) => r.type === 'folder' && !r.archivedAt && r.id !== item.id).sort((a, b) => a.name.localeCompare(b.name));
  const inside = (parentId: string | null, depth: number): Destination[] =>
    folders.filter((f) => f.parentId === parentId).flatMap((folder) => [{ folder, depth }, ...inside(folder.id, depth + 1)]);
  return inside(null, 0);
}

/** Whether there is anywhere to move it: out to the top level, or into another folder there. */
export function canMove(item: ResourceInfo, resources: readonly ResourceInfo[]): boolean {
  return !!item.parentId || resources.some((r) => r.type === 'folder' && !r.parentId && !r.archivedAt && r.id !== item.id);
}
