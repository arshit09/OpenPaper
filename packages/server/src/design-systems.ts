import { readFile, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import {
  applyDesignTokens,
  MAX_DESIGN_SYSTEM_TEXT,
  mergeDesignTokens,
  parseDesignTokens,
  tokenCssName,
  tokenDrift,
  type DesignSystem,
  type DesignSystemInfo,
  type DesignSystemSource,
  type DesignToken,
  type TokenDraft,
  type TokenDrift,
} from '@openpaper/core';
import { decodeText, writeFileAtomic } from './fs-utils.ts';
import type { ActorRef, DocumentHub } from './hub.ts';
import type { FileStore, ResourceEntry } from './storage.ts';

/** Documents a design system can be linked to. Text is given to agents as written; CSS and JSON for their tokens. */
const TEXT_DOCUMENTS = ['.md', '.mdx', '.markdown', '.txt'];
const TOKEN_DOCUMENTS = ['.css', '.json'];
export const DESIGN_DOCUMENTS = [...TEXT_DOCUMENTS, ...TOKEN_DOCUMENTS];
const MAX_DOCUMENT_BYTES = 1024 * 1024;

interface SystemsFile {
  version: 1;
  systems: Record<string, DesignSystem>;
}

/** A source with the tokens it defines. */
interface Source extends DesignSystemSource {
  drafts: readonly TokenDraft[];
}

export type DesignSystemPatch = { [K in keyof DesignSystem]?: DesignSystem[K] | null };

/**
 * The design systems set on files and folders, kept in `<home>/design-systems.json`. A file follows the ones of
 * the folders it is in, outermost first, then its own, so the nearest one wins; `ownOnly` stops at that file or
 * folder. Links are read when they're needed: what they point at can change at any time.
 */
export class DesignSystems {
  private systems = new Map<string, DesignSystem>();
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly hub: DocumentHub,
    private readonly store: FileStore
  ) {}

  async init(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as SystemsFile;
      for (const [id, system] of Object.entries(raw?.systems ?? {})) {
        if (typeof system?.text === 'string' && this.store.get(id)) this.systems.set(id, system);
      }
    } catch {
      // Missing or unreadable: start empty.
    }
  }

  /** Whether one is set on this file or folder itself. */
  has(id: string): boolean {
    const system = this.systems.get(id);
    return !!system && !!(system.text || system.link);
  }

  /** Change what is set on a file or folder (null clears a field). With nothing left to follow, it has no design system. */
  async set(id: string, patch: DesignSystemPatch): Promise<void> {
    this.entry(id);
    const { text, link, ownOnly } = { ...this.systems.get(id), ...patch };
    if ((text?.length ?? 0) > MAX_DESIGN_SYSTEM_TEXT) {
      throw new Error(`A design system holds up to ${MAX_DESIGN_SYSTEM_TEXT.toLocaleString('en')} characters. Keep it in a document and link that instead.`);
    }
    // A link that stays is left alone, so the text can change while its document is missing.
    if (patch.link && JSON.stringify(patch.link) !== JSON.stringify(this.systems.get(id)?.link)) await this.checkLink(id, patch.link);
    const next: DesignSystem = { text: text?.trim() ? text : '', ...(link ? { link } : {}), ...(ownOnly ? { ownOnly: true } : {}) };
    if (next.text || next.link || next.ownOnly) this.systems.set(id, next);
    else this.systems.delete(id);
    await this.save();
  }

  /** A new file starts with the tokens it should follow. A copy keeps its look, and follows what the original does. */
  async start(fileId: string, copyOf?: string): Promise<void> {
    if (!copyOf) return void (await this.applyTokens(fileId, { kind: 'system', id: 'openpaper', name: 'OpenPaper' }, { undoable: false }));
    const system = this.systems.get(copyOf);
    if (!system) return;
    this.systems.set(fileId, system);
    await this.save();
  }

  /** The file or folder was deleted. */
  async forget(id: string): Promise<void> {
    if (this.systems.delete(id)) await this.save();
  }

  /** Whether a file or folder has a design system to follow: its own, or that of a folder around it. */
  isSet(id: string): boolean {
    return this.chain(id).some((r) => this.has(r.id));
  }

  /** Everything a file or folder follows, weakest first, and the tokens that makes. */
  async resolve(id: string): Promise<{ sources: DesignSystemSource[]; tokens: DesignToken[] }> {
    const seen = new Set<string>();
    const sources: Source[] = [];
    for (const r of this.chain(id)) sources.push(...(await this.sourcesOf(r, seen)));
    return {
      sources: sources.map(({ drafts: _drafts, ...source }) => source),
      tokens: mergeDesignTokens(sources.map((s) => s.drafts)),
    };
  }

  async info(id: string): Promise<DesignSystemInfo> {
    const entry = this.entry(id);
    const { sources, tokens } = await this.resolve(id);
    const outer = this.store.ancestorsOf(id).find((a) => this.has(a.id));
    return {
      own: this.systems.get(id) ?? null,
      inherits: outer ? { id: outer.id, name: outer.name } : null,
      sources,
      tokens,
      drift: entry.type === 'file' ? tokenDrift((await this.hub.get(id)).doc.tokens, tokens) : { missing: [], different: [] },
      fileCount: this.filesIn(entry).length,
    };
  }

  /**
   * Put the design system's tokens into a file, or into every file in a folder (each gets the ones it follows).
   * An undoable change in each file. Returns the files that changed.
   */
  async applyTokens(id: string, actor: ActorRef, opts: { undoable?: boolean } = {}): Promise<Array<TokenDrift & { fileId: string; name: string }>> {
    const changed: Array<TokenDrift & { fileId: string; name: string }> = [];
    for (const file of this.filesIn(this.entry(id))) {
      const { tokens } = await this.resolve(file.id);
      if (!tokens.length) continue;
      const live = await this.hub.get(file.id);
      const drift = live.transact(actor, 'Update design system tokens', (tx) => applyDesignTokens(tx, tokens), opts);
      if (drift.missing.length || drift.different.length) changed.push({ fileId: file.id, name: file.name, ...drift });
    }
    return changed;
  }

  private entry(id: string): ResourceEntry {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Resource not found: "${id}". Use list_resources to find ids.`);
    return entry;
  }

  /** The file or folder itself, or the files inside a folder at any depth (archived ones are left alone). */
  private filesIn(entry: ResourceEntry): ResourceEntry[] {
    return entry.type === 'file' ? [entry] : this.store.descendantsOf(entry.id).filter((r) => r.type === 'file' && !r.archivedAt);
  }

  /** The folders whose design systems count for `id`, outermost first, then `id` itself. */
  private chain(id: string): ResourceEntry[] {
    const inwards: ResourceEntry[] = [];
    for (const r of [this.entry(id), ...this.store.ancestorsOf(id)]) {
      inwards.unshift(r);
      if (this.systems.get(r.id)?.ownOnly) break;
    }
    return inwards;
  }

  /** What one design system brings: what it is linked to, then its own text. */
  private async sourcesOf(on: ResourceEntry, seen: Set<string>): Promise<Source[]> {
    const system = this.systems.get(on.id);
    if (!system || seen.has(on.id)) return [];
    seen.add(on.id);
    const base = { on: { id: on.id, name: on.name, type: on.type } };
    const out: Source[] = [];
    if (system.link?.kind === 'file') out.push(...(await this.linkedFile(base, system.link.fileId, seen)));
    if (system.link?.kind === 'document') out.push(await this.linkedDocument(base, system.link.path));
    if (system.text) {
      const drafts = parseDesignTokens(system.text);
      out.push({ ...base, kind: 'text', name: on.name, text: system.text, tokenCount: drafts.length, drafts });
    }
    return out;
  }

  /** Another OpenPaper file: what its own design system says, then the tokens it has. */
  private async linkedFile(base: Pick<Source, 'on'>, fileId: string, seen: Set<string>): Promise<Source[]> {
    const entry = this.store.get(fileId);
    const source = { ...base, kind: 'file' as const, name: entry?.name ?? 'Deleted file', fileId };
    if (entry?.type !== 'file') return [{ ...source, tokenCount: 0, drafts: [], error: 'The linked file was deleted.' }];
    const inner = await this.sourcesOf(entry, seen);
    try {
      const { doc } = await this.hub.get(fileId);
      const drafts = doc.tokens.map((t) => ({ name: tokenCssName(t), type: t.type, value: t.value }));
      return [...inner, { ...source, tokenCount: drafts.length, drafts }];
    } catch {
      return [...inner, { ...source, tokenCount: 0, drafts: [], error: "The linked file can't be opened." }];
    }
  }

  private async linkedDocument(base: Pick<Source, 'on'>, path: string): Promise<Source> {
    const source = { ...base, kind: 'document' as const, name: basename(path), path };
    try {
      const text = await readDocument(path);
      const drafts = parseDesignTokens(text);
      const readable = TEXT_DOCUMENTS.includes(extname(path).toLowerCase());
      return {
        ...source,
        ...(readable ? { text: text.slice(0, MAX_DESIGN_SYSTEM_TEXT) } : {}),
        ...(readable && text.length > MAX_DESIGN_SYSTEM_TEXT ? { truncated: true } : {}),
        tokenCount: drafts.length,
        drafts,
      };
    } catch (error) {
      return { ...source, tokenCount: 0, drafts: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async checkLink(id: string, link: NonNullable<DesignSystem['link']>): Promise<void> {
    if (link.kind === 'document') return void (await readDocument(link.path));
    if (!this.store.has(link.fileId)) throw new Error(`File not found: "${link.fileId}".`);
    if (link.fileId === id) throw new Error("A file can't be linked to itself.");
  }

  private save(): Promise<void> {
    const snapshot = JSON.stringify({ version: 1, systems: Object.fromEntries(this.systems) } satisfies SystemsFile, null, 2);
    const write = this.writes.then(() => writeFileAtomic(this.path, snapshot));
    this.writes = write.catch(() => {});
    return write;
  }
}

async function readDocument(path: string): Promise<string> {
  const name = basename(path);
  if (!isAbsolute(path) || !DESIGN_DOCUMENTS.includes(extname(path).toLowerCase())) {
    throw new Error(`"${name}" can't be a design system. Link a ${DESIGN_DOCUMENTS.join(', ')} file.`);
  }
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`"${name}" isn't there any more (${path}).`);
  if (info.size > MAX_DOCUMENT_BYTES) throw new Error(`"${name}" is too large for a design system (over 1 MB).`);
  return decodeText(await readFile(path));
}
