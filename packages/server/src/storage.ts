import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  cleanResourceName,
  cloneDocument,
  createDocument,
  loadDocument,
  normalizeDocument,
  type PaperDocument,
  ulid,
  ULID_RE,
} from '@openpaper/core';
import { writeFileAtomic } from './fs-utils.ts';
import type { OpenPaperPaths } from './paths.ts';

export interface ResourceEntry {
  id: string;
  type: 'file' | 'folder';
  name: string;
  /** Folder id, or null for top-level ("drafts"). */
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  /** When it was archived (absent while it isn't): out of the file browser until it's unarchived. */
  archivedAt?: string;
}

interface IndexFile {
  version: 1;
  resources: Record<string, ResourceEntry>;
}


/**
 * Local file storage. Each design lives in `<home>/files/<id>.json`; `index.json`
 * keeps lightweight metadata (names, folders, timestamps) so listing is cheap.
 */
export class FileStore {
  private index: IndexFile = { version: 1, resources: {} };
  private indexWrite: Promise<void> = Promise.resolve();

  constructor(readonly paths: OpenPaperPaths) {}

  async init(): Promise<void> {
    for (const dir of [this.paths.home, this.paths.files, this.paths.assets, this.paths.cache]) {
      await mkdir(dir, { recursive: true });
    }
    try {
      const raw = JSON.parse(await readFile(this.paths.index, 'utf8')) as IndexFile;
      if (raw?.version === 1 && raw.resources) this.index = raw;
    } catch {
      // Missing or corrupt index: rebuilt from disk below.
    }
    await this.reconcile();
  }

  /** Make the index agree with the files actually on disk. */
  private async reconcile(): Promise<void> {
    const onDisk = new Set<string>();
    for (const name of await readdir(this.paths.files)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (!ULID_RE.test(id)) continue;
      onDisk.add(id);
      if (!this.index.resources[id]) {
        try {
          const doc = normalizeDocument(JSON.parse(await readFile(join(this.paths.files, name), 'utf8')));
          this.index.resources[id] = {
            id,
            type: 'file',
            name: doc.name,
            parentId: null,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
          };
        } catch {
          // Skip unreadable files rather than failing startup.
        }
      }
    }
    for (const entry of Object.values(this.index.resources)) {
      if (entry.type === 'file' && !onDisk.has(entry.id)) delete this.index.resources[entry.id];
    }
    await this.flushIndex();
  }

  private flushIndex(): Promise<void> {
    const snapshot = JSON.stringify(this.index, null, 2);
    this.indexWrite = this.indexWrite.then(() => writeFileAtomic(this.paths.index, snapshot)).catch(() => {});
    return this.indexWrite;
  }

  private filePath(id: string): string {
    if (!ULID_RE.test(id)) throw new Error(`Invalid file id "${id}"`);
    return join(this.paths.files, `${id}.json`);
  }

  list(): ResourceEntry[] {
    return Object.values(this.index.resources);
  }

  get(id: string): ResourceEntry | undefined {
    return this.index.resources[id];
  }

  has(id: string): boolean {
    return this.index.resources[id]?.type === 'file';
  }

  async load(id: string): Promise<PaperDocument> {
    const text = await readFile(this.filePath(id), 'utf8');
    return loadDocument(JSON.parse(text));
  }

  async save(doc: PaperDocument): Promise<void> {
    await writeFileAtomic(this.filePath(doc.id), JSON.stringify(doc));
    const entry = this.index.resources[doc.id];
    this.index.resources[doc.id] = {
      id: doc.id,
      type: 'file',
      name: doc.name,
      parentId: entry?.parentId ?? null,
      createdAt: entry?.createdAt ?? doc.createdAt,
      updatedAt: doc.updatedAt,
    };
    await this.flushIndex();
  }

  async create(opts: { name?: string; cloneFrom?: PaperDocument; parentId?: string | null } = {}): Promise<PaperDocument> {
    const doc = opts.cloneFrom ? cloneDocument(opts.cloneFrom, { name: opts.name }) : createDocument({ name: opts.name });
    await this.save(doc);
    if (opts.parentId && this.index.resources[opts.parentId]?.type === 'folder') {
      this.index.resources[doc.id]!.parentId = opts.parentId;
      await this.flushIndex();
    }
    return doc;
  }

  isFolder(id: string | null | undefined): boolean {
    return !!id && this.index.resources[id]?.type === 'folder';
  }

  async createFolder(name: string, parentId: string | null = null): Promise<ResourceEntry> {
    if (parentId && !this.isFolder(parentId)) throw new Error(`Folder not found: "${parentId}"`);
    const now = new Date().toISOString();
    const entry: ResourceEntry = {
      id: ulid(),
      type: 'folder',
      name: cleanResourceName(name) || 'Untitled folder',
      parentId,
      createdAt: now,
      updatedAt: now,
    };
    this.index.resources[entry.id] = entry;
    await this.flushIndex();
    return entry;
  }

  /** Rename a folder (files are renamed through their open document). */
  async renameFolder(id: string, name: string): Promise<ResourceEntry> {
    const entry = this.index.resources[id];
    if (!entry || entry.type !== 'folder') throw new Error(`Folder not found: "${id}"`);
    entry.name = name;
    entry.updatedAt = new Date().toISOString();
    await this.flushIndex();
    return entry;
  }

  /** The folders `id` sits in, innermost first. */
  ancestorsOf(id: string): ResourceEntry[] {
    const out: ResourceEntry[] = [];
    const seen = new Set([id]);
    let parent = this.index.resources[id]?.parentId;
    while (parent && !seen.has(parent)) {
      const entry = this.index.resources[parent];
      if (!entry) break;
      out.push(entry);
      seen.add(parent);
      parent = entry.parentId;
    }
    return out;
  }

  /** Everything inside a folder, at any depth (nothing for a file). */
  descendantsOf(id: string): ResourceEntry[] {
    const all = this.list();
    const out: ResourceEntry[] = [];
    const queue = [id];
    const seen = new Set(queue);
    while (queue.length) {
      const folder = queue.shift()!;
      for (const child of all) {
        if (child.parentId !== folder || seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
        if (child.type === 'folder') queue.push(child.id);
      }
    }
    return out;
  }

  /** The entries for `ids` (each once), or an error naming the first that doesn't exist. */
  private entriesFor(ids: readonly string[]): ResourceEntry[] {
    return [...new Set(ids)].map((id) => {
      const entry = this.index.resources[id];
      if (!entry) throw new Error(`Resource not found: "${id}". Use list_resources to find ids.`);
      return entry;
    });
  }

  /**
   * Move files and folders into a folder (null: the top level). Every item is checked first: if one can't move,
   * nothing moves. Items already there are returned as `unchanged`.
   */
  async moveResources(ids: readonly string[], parentId: string | null): Promise<{ moved: ResourceEntry[]; unchanged: ResourceEntry[] }> {
    const entries = this.entriesFor(ids);
    const target = parentId ? this.index.resources[parentId] : null;
    if (parentId && target?.type !== 'folder') throw new Error(`Folder not found: "${parentId}"`);
    if (target?.archivedAt) throw new Error(`"${target.name}" is archived. Unarchive it before moving things into it.`);
    const chosen = new Set(entries.map((e) => e.id));
    const targetChain = parentId ? new Set([parentId, ...this.ancestorsOf(parentId).map((a) => a.id)]) : new Set<string>();
    for (const e of entries) {
      if (targetChain.has(e.id)) throw new Error(`"${e.name}" can't move into itself or a folder inside it. Nothing was moved.`);
      const movingWith = this.ancestorsOf(e.id).find((a) => chosen.has(a.id));
      if (movingWith) throw new Error(`"${e.name}" is inside "${movingWith.name}", which is moving too: pass the folder or what's inside it, not both. Nothing was moved.`);
    }
    const moved = entries.filter((e) => e.parentId !== parentId);
    for (const e of moved) e.parentId = parentId;
    if (moved.length) await this.flushIndex();
    return { moved, unchanged: entries.filter((e) => !moved.includes(e)) };
  }

  /**
   * Archive files and folders: a folder takes everything inside it along. Every id is checked first. Items
   * archived already are returned as `unchanged`.
   */
  async archive(ids: readonly string[]): Promise<{ archived: ResourceEntry[]; unchanged: ResourceEntry[] }> {
    const entries = this.entriesFor(ids);
    const now = new Date().toISOString();
    const archived = entries.filter((e) => !e.archivedAt);
    for (const e of archived) {
      for (const item of [e, ...this.descendantsOf(e.id)]) item.archivedAt ??= now;
    }
    if (archived.length) await this.flushIndex();
    return { archived, unchanged: entries.filter((e) => !archived.includes(e)) };
  }

  /**
   * Bring archived files and folders back; a folder brings everything inside it. An item whose folder stays
   * archived moves to the top level. Every id is checked first: if one isn't archived, nothing changes.
   */
  async unarchive(ids: readonly string[]): Promise<ResourceEntry[]> {
    const entries = this.entriesFor(ids);
    const notArchived = entries.find((e) => !e.archivedAt);
    if (notArchived) throw new Error(`"${notArchived.name}" isn't archived. Nothing was unarchived.`);
    const back = new Set<ResourceEntry>();
    for (const e of entries) for (const item of [e, ...this.descendantsOf(e.id)]) back.add(item);
    for (const item of back) delete item.archivedAt;
    for (const e of entries) {
      const parent = e.parentId ? this.index.resources[e.parentId] : undefined;
      if (e.parentId && (!parent || parent.archivedAt)) e.parentId = null;
    }
    await this.flushIndex();
    return entries;
  }

  async delete(id: string): Promise<void> {
    const entry = this.index.resources[id];
    if (!entry) return;
    if (entry.type === 'file') await rm(this.filePath(id), { force: true });
    else {
      for (const child of Object.values(this.index.resources)) if (child.parentId === id) child.parentId = entry.parentId;
    }
    delete this.index.resources[id];
    await this.flushIndex();
  }
}
