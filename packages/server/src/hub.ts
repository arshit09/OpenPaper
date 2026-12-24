import { EventEmitter } from 'node:events';
import { cleanResourceName, History, joinPatches, OpError, patchIds, renameFile, Transaction, type ChangeKind, type Patch, type PaperDocument } from '@openpaper/core';
import type { FileStore } from './storage.ts';

export interface ActorRef {
  kind: 'user' | 'agent' | 'system';
  /** Editor client id or MCP session id. */
  id: string;
  name: string;
}

export interface CommitEvent {
  fileId: string;
  version: number;
  patch: Patch;
  actor: ActorRef;
  label: string;
  kind: ChangeKind;
}

const SAVE_DEBOUNCE_MS = 400;
/** Longest a change waits to be saved while changes keep coming (an agent streaming writes). */
const SAVE_MAX_WAIT_MS = 3000;

/** One open document: the authoritative in-memory copy plus history and persistence. */
export class LiveDocument {
  version = 0;
  /** Set once the file is closed for deletion: later commits (a tool still running) are refused, not saved. */
  closed = false;
  /** Last time the file was asked for or changed (epoch ms): the hub lets go of files left alone. */
  lastUsedAt = Date.now();
  private readonly history = new History();
  private saveTimer: NodeJS.Timeout | null = null;
  /** When the oldest unsaved change was made (0: everything is saved or saving). */
  private dirtySince = 0;
  private savePromise: Promise<void> = Promise.resolve();

  constructor(
    public doc: PaperDocument,
    private readonly store: FileStore,
    private readonly emit: (event: CommitEvent) => void
  ) {}

  get id(): string {
    return this.doc.id;
  }

  /**
   * Run a synchronous mutation. Throwing (e.g. OpError) aborts without committing.
   * Returns whatever `fn` returns.
   */
  transact<T>(actor: ActorRef, label: string, fn: (tx: Transaction) => T, opts: { undoable?: boolean } = {}): T {
    if (this.closed) throw new OpError('This file was deleted.');
    const before = this.doc;
    const tx = new Transaction(before);
    const result = fn(tx);
    if (!tx.hasChanges) return result;
    const { doc, patch, inverse } = tx.commit();
    this.doc = doc;
    this.version++;
    if (opts.undoable !== false) this.history.record(actor, label, patch, inverse, doc);
    else this.history.foldIn(before, doc, patch);
    this.emit({ fileId: doc.id, version: this.version, patch, actor, label, kind: 'edit' });
    this.scheduleSave();
    return result;
  }

  /** Forget every undo and redo step: the content was replaced from elsewhere (another Git branch, a pull). */
  clearHistory(): void {
    this.history.clear();
  }

  /** Undo the newest change the actor reaches; returns its label, or null when there is nothing to undo. */
  undo(actor: ActorRef): string | null {
    return this.step(actor, 'undo', this.closed ? null : this.history.undo(actor, this.doc));
  }

  redo(actor: ActorRef): string | null {
    return this.step(actor, 'redo', this.closed ? null : this.history.redo(actor, this.doc));
  }

  private step(actor: ActorRef, kind: 'undo' | 'redo', step: { label: string; patch: Patch; doc: PaperDocument } | null): string | null {
    if (!step) return null;
    this.doc = step.doc;
    let patch = step.patch;
    // Undo leaves alone what someone else has edited since, so instances may have to catch up with their component.
    const tx = new Transaction(step.doc);
    tx.followChanges(patchIds(patch, 'nodes'));
    if (tx.hasChanges) {
      const caughtUp = tx.commit();
      this.history.foldIn(step.doc, caughtUp.doc, caughtUp.patch);
      this.doc = caughtUp.doc;
      patch = joinPatches(patch, caughtUp.patch);
    }
    this.version++;
    this.emit({ fileId: this.doc.id, version: this.version, patch, actor, label: `${kind === 'undo' ? 'Undo' : 'Redo'} ${step.label}`, kind });
    this.scheduleSave();
    return step.label;
  }

  private scheduleSave(): void {
    if (this.closed) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.dirtySince ||= Date.now();
    // Saved once changes pause, and at least every few seconds while they don't: a crash during a
    // long run of edits loses seconds, not the whole run.
    const wait = Math.max(0, Math.min(SAVE_DEBOUNCE_MS, this.dirtySince + SAVE_MAX_WAIT_MS - Date.now()));
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, wait);
  }

  /** Persist now (also waits for any in-flight save). */
  flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.dirtySince = 0;
    const snapshot = this.doc;
    this.savePromise = this.savePromise
      .then(() => this.store.save(snapshot))
      .catch((error) => console.error(`[openpaper] failed to save ${snapshot.id}:`, error));
    return this.savePromise;
  }
}

/**
 * All open documents, loaded lazily from the FileStore.
 *
 * Files left alone are let go of (`releaseIdle`), so a long session doesn't keep every file it ever
 * opened, with its undo history, in memory. A released file is only held weakly: whatever still has
 * it (a tool call or image generation in progress) keeps using that same copy, and asking for the
 * file brings it back rather than loading a second copy from disk that the two would fight over.
 */
export class DocumentHub extends EventEmitter<{ commit: [CommitEvent] }> {
  private readonly open = new Map<string, LiveDocument>();
  private readonly loading = new Map<string, Promise<LiveDocument>>();
  private readonly released = new Map<string, WeakRef<LiveDocument>>();
  /** A released file's version, so loading it again counts on from there: versions never go back. */
  private readonly versions = new Map<string, number>();

  constructor(readonly store: FileStore) {
    super();
  }

  isOpen(fileId: string): boolean {
    return this.find(fileId) !== undefined;
  }

  openIds(): string[] {
    return [...this.open.keys()];
  }

  peek(fileId: string): LiveDocument | undefined {
    return this.find(fileId);
  }

  async get(fileId: string): Promise<LiveDocument> {
    const existing = this.find(fileId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const pending = this.loading.get(fileId);
    if (pending) return pending;
    if (!this.store.has(fileId)) throw new OpError(`File not found: "${fileId}". Use list_resources to find files.`);
    const promise = this.store
      .load(fileId)
      .then((doc) => {
        const live = this.track(doc);
        live.version = this.versions.get(fileId) ?? 0;
        this.versions.delete(fileId);
        return live;
      })
      .finally(() => this.loading.delete(fileId));
    this.loading.set(fileId, promise);
    return promise;
  }

  /** Register a freshly created document. */
  adopt(doc: PaperDocument): LiveDocument {
    return this.track(doc);
  }

  private track(doc: PaperDocument): LiveDocument {
    const live: LiveDocument = new LiveDocument(doc, this.store, (e) => {
      live.lastUsedAt = Date.now();
      // Changed while released (by whoever still held it): it's in use again.
      if (this.open.get(e.fileId) !== live && this.released.get(e.fileId)?.deref() === live) this.reopen(e.fileId, live);
      this.emit('commit', e);
    });
    this.open.set(doc.id, live);
    return live;
  }

  /** The loaded copy of a file: open, or released but still held somewhere (then it's open again). */
  private find(fileId: string): LiveDocument | undefined {
    const open = this.open.get(fileId);
    if (open) return open;
    const live = this.released.get(fileId)?.deref();
    if (live) this.reopen(fileId, live);
    else this.released.delete(fileId);
    return live;
  }

  private reopen(fileId: string, live: LiveDocument): void {
    this.released.delete(fileId);
    this.versions.delete(fileId);
    this.open.set(fileId, live);
  }

  /**
   * Save and let go of every file nobody has asked for or changed in `idleMs` that `inUse` doesn't
   * claim (an editor showing it). Its undo history goes too, once nothing holds the file any more.
   * Returns the ids let go of.
   */
  async releaseIdle(idleMs: number, inUse: (fileId: string) => boolean): Promise<string[]> {
    const idle = (live: LiveDocument) => !live.closed && Date.now() - live.lastUsedAt >= idleMs && !inUse(live.id);
    const out: string[] = [];
    for (const [fileId, live] of [...this.open]) {
      if (!idle(live)) continue;
      await live.flush();
      // Asked for or changed while it saved.
      if (this.open.get(fileId) !== live || !idle(live)) continue;
      this.open.delete(fileId);
      this.released.set(fileId, new WeakRef(live));
      this.versions.set(fileId, live.version);
      out.push(fileId);
    }
    return out;
  }

  /** Rename a file (an undoable change by `actor`) or a folder. An empty name keeps the current one. Returns the name now. */
  async rename(actor: ActorRef, id: string, name: string): Promise<string> {
    const entry = this.store.get(id);
    if (!entry) throw new OpError(`Resource not found: ${id}`);
    const clean = cleanResourceName(name);
    if (!clean || clean === entry.name) return entry.name;
    if (entry.type === 'folder') return (await this.store.renameFolder(id, clean)).name;
    const live = await this.get(id);
    const renamed = live.transact(actor, 'Rename file', (tx) => renameFile(tx, clean));
    await live.flush();
    return renamed;
  }

  /** Close a file that is about to be deleted: it saves what it has and refuses later changes. */
  async close(fileId: string): Promise<void> {
    const live = this.find(fileId);
    this.versions.delete(fileId);
    if (!live) return;
    live.closed = true;
    await live.flush();
    this.open.delete(fileId);
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.open.values()].map((d) => d.flush()));
  }
}
