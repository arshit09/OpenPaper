import type { LayoutMap, NodeRecord, PaperDocument } from '@openpaper/core';
import type { AssetResolver } from '../assets.ts';
import type { DesignSystems } from '../design-systems.ts';
import type { FontService } from '../fonts/fonts.ts';
import type { DocumentHub } from '../hub.ts';
import type { MediaStore } from '../media.ts';
import type { OpenPaperPaths } from '../paths.ts';
import type { ActivityKind, PresenceService } from '../presence.ts';
import type { RenderService } from '../render/service.ts';
import type { FileStore } from '../storage.ts';
import type { ViewRegistry } from '../views.ts';
import type { ImageGenService } from '../images.ts';
import type { TailwindService } from '../tailwind.ts';
import type { SiteStore } from '../sites/store.ts';
import type { VcsService } from '../vcs/service.ts';
import { ToolError, type Call, type FileCall } from './tool.ts';
import { editorHash, firstPageId } from '@openpaper/core';

/** The user's live sites (their own dev servers, framed in OpenPaper). */
export interface SiteControl {
  store: SiteStore;
  /** Take a site out of OpenPaper: its proxy stops and the agent's chat about it goes. The project folder stays. */
  remove(id: string): Promise<void>;
}

/** Services available to tool handlers. */
export interface ToolEnv {
  hub: DocumentHub;
  store: FileStore;
  designSystems: DesignSystems;
  views: ViewRegistry;
  presence: PresenceService;
  render: RenderService;
  fonts: FontService;
  assets: AssetResolver;
  media: MediaStore;
  tailwind: TailwindService;
  images: ImageGenService;
  paths: OpenPaperPaths;
  /** Version control: designs kept as folders in Git repositories (unset: not available on this server). */
  vcs?: VcsService;
  /** Live sites (unset: not available on this server). */
  sites?: SiteControl;
  baseUrl(): string;
  /** Tell editors an agent opened a file (they may offer to show it). */
  agentOpenedFile(fileId: string, pageId: string | null, agentName: string): void;
  /** The file list changed (files, folders or live sites): home screens refresh. */
  resourcesChanged(): void;
}

/** The page the user is viewing in this file (falls back to the first page). */
export function activePageId(call: FileCall): string {
  const d = call.live.doc;
  const viewed = call.env.views.viewFor(d.id)?.pageId;
  if (viewed && d.pages[viewed]) return viewed;
  const first = firstPageId(d);
  if (!first) throw new ToolError('This file has no pages.');
  return first;
}

/** Resolve an explicit or default page id, with Paper's error messages. */
export function resolvePageId(call: FileCall, pageId: string | undefined): string {
  const d = call.live.doc;
  const id = pageId ?? activePageId(call);
  const item = d.pageList.find((p) => p.id === id);
  if (item?.type === 'divider') {
    throw new ToolError(`"${id}" is a divider in the page list, which has no canvas. Use a page ID from get_basic_info.`);
  }
  const page = d.pages[id];
  if (!page) throw new ToolError(`Page not found: "${id}". Use get_basic_info to list the pages in the currently open file.`);
  if (!d.nodes[page.rootId]) throw new ToolError(`Page root not found: "${id}".`);
  return id;
}

/** Measured layout for a page (null when nothing can render it). */
export async function layoutFor(call: FileCall, pageId: string | null): Promise<LayoutMap | null> {
  if (!pageId) return null;
  try {
    return await call.env.render.measurePage(call.live.doc, call.live.version, pageId);
  } catch {
    return null;
  }
}

export function record(call: FileCall, nodeIds: string[], kind: ActivityKind) {
  call.env.presence.record(call.session, call.live.id, nodeIds, kind, call.tool.name);
}

export function nodeNotFoundLong(id: string, hint = 'Use get_tree_summary or get_children to discover valid node IDs.'): string {
  return `Node not found: "${id}". The node may have been deleted, the ID is incorrect, or it exists in a different file. ${hint}`;
}

export function requireNode(call: FileCall, id: string, message = nodeNotFoundLong(id)): NodeRecord {
  const node = call.live.doc.nodes[id];
  if (!node) throw new ToolError(message);
  return node;
}

export function editorUrl(call: Call, fileId: string, pageId?: string | null): string {
  return `${call.env.baseUrl()}/${editorHash({ name: 'file', fileId, pageId: pageId ?? undefined })}`;
}
