import {
  arrangePages as arrangePagesIn,
  basicInfo,
  cleanResourceName,
  createPage as createPageIn,
  deletePage,
  describePageList,
  duplicatePage as duplicatePageIn,
  OpError,
  parseFileReference,
  readerOf,
  updatePage,
  type RulerGuides,
} from '@openpaper/core';
import type { ResourceEntry } from '../storage.ts';
import { activePageId, editorUrl, layoutFor, resolvePageId } from './context.ts';
import { designSystemNote } from './design-system-tools.ts';
import { GUIDES } from './guides.ts';
import { z } from 'zod';
import { type Call, count, defineTool, type FileCall, ToolError } from './tool.ts';

/** What a canvas color may be: a hex color, a color function or a named color. */
const CSS_COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\(.+\)|[a-z]+)$/i;

export const PAGE_ICONS = [
  'arrow',
  'padlock',
  'check',
  'cross',
  'info',
  'question',
  'design',
  'vector',
  'images',
  'table',
  'presentation',
  'blueprint',
  'swatches',
  'bar-chart',
  'line-chart',
  'pie-chart',
  'paper',
] as const;

const iconParam = z
  .enum(PAGE_ICONS)
  .describe(
    'Decorative icon shown in the page list (it does not change page behavior). Notes: arrow: a bold arrow, handy for a starting page; design: a pen nib, for design work; paper: a crumpled sheet, for scraps and junk.'
  );

const ADJECTIVES = ['Quiet', 'Bright', 'Gentle', 'Bold', 'Velvet', 'Crisp', 'Golden', 'Hidden', 'Lucky', 'Amber', 'Silver', 'Misty', 'Brave', 'Calm', 'Wild', 'Sunny'];
const NOUNS = ['harbor', 'meadow', 'canyon', 'lantern', 'orchard', 'comet', 'garden', 'river', 'atlas', 'pebble', 'summit', 'island', 'compass', 'feather', 'grove', 'studio'];

function randomName(): string {
  const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)]!;
  return `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
}

function ms(iso: string): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

/** The top level of the file browser, where `parentId` arguments can't name a folder. */
const ROOT = 'root';

const folderParam = z.string();

/** A folder argument: a folder's id, or "root" (or nothing) for the top level. Archived folders take nothing in. */
function folderArg(call: Call, id: string | undefined): string | null {
  if (id === undefined || id === '' || id === ROOT) return null;
  const entry = call.env.store.get(id);
  if (entry?.type !== 'folder') throw new ToolError(`Folder not found: "${id}". Use list_resources to find folder ids, or "root" for the top level.`);
  if (entry.archivedAt) throw new ToolError(`"${entry.name}" is archived. Unarchive it first with unarchive_resources.`);
  return id;
}

function describeResource(r: ResourceEntry) {
  return { id: r.id, name: r.name, type: r.type, ...(r.parentId ? { parentId: r.parentId } : {}), ...(r.archivedAt ? { archived: true } : {}) };
}

/** A store error (unknown id, a move into itself) as the agent's to fix. */
async function storeCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

export const openFile = defineTool({
  name: 'open_file',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description:
    'Open an OpenPaper file by id or URL so later calls can target it. pageId only applies when the file is not already open; an open file never switches pages under the user. Returns the same payload as get_basic_info.',
  input: z.object({
    fileId: z.string().min(1).describe('The file to open: a bare file id, a /file/<id> route or an OpenPaper file URL.'),
    pageId: z
      .string()
      .optional()
      .describe('Page to show when the file is first opened. Ignored when the file is already open so the user is not pulled away from their page.'),
  }),
  async run(call) {
    const ref = parseFileReference(call.args.fileId);
    if (!ref) throw new ToolError('Could not parse a file ID from the provided value');
    if (!call.env.store.has(ref.fileId)) throw new ToolError(`File not found: ${ref.fileId}`);
    const live = await call.env.hub.get(ref.fileId);
    const sub: FileCall = { ...call, live };
    const requested = (typeof call.args.pageId === 'string' && call.args.pageId.trim()) || ref.pageId || undefined;
    const pageId = resolvePageId(sub, requested);
    call.env.agentOpenedFile(live.id, requested ?? null, call.actor.name);
    const layout = await layoutFor(sub, pageId);
    return {
      data: {
        ...basicInfo(readerOf(live.doc), { pageId, activePageId: activePageId(sub), layout, url: editorUrl(call, live.id, pageId) }),
        ...(await designSystemNote(sub)),
      },
    };
  },
});

export const listResources = defineTool({
  name: 'list_resources',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description:
    'Lists the files and folders on this computer. Every entry carries its type ("file" | "folder") and, unless it sits at the top level, a parentId. Files that are open in an editor come first — `open` = open in some editor tab, `active` = the tab in front of the user — followed by everything else, newest update first. Archived items are left out unless you pass includeArchived. Pass parentId to list one folder\'s contents; keep raising limit until truncated is gone before treating the list as complete.',
  input: z.object({
    limit: z.number().int().min(1).max(200).optional().describe('Maximum number of items to return (default 50).'),
    parentId: folderParam.optional().describe('Only list what sits directly inside this folder ("root" for the top level).'),
    includeArchived: z.boolean().optional().describe('Also list archived files and folders, marked archived: true. Use it to find ids for unarchive_resources.'),
  }),
  async run(call) {
    const limit = (call.args.limit as number | undefined) ?? 50;
    const parentArg = call.args.parentId as string | undefined;
    const parent = parentArg === undefined ? undefined : parentArg === '' || parentArg === ROOT ? null : parentArg;
    if (parent && !call.env.store.isFolder(parent)) throw new ToolError(`Folder not found: "${parent}". Use list_resources to find folder ids.`);
    const all = call.env.store
      .list()
      .filter((r) => (call.args.includeArchived || !r.archivedAt) && (parent === undefined || (r.parentId ?? null) === parent));
    const openIds = call.env.views.openFileIds();
    const activeId = call.env.views.activeFileId();
    const byId = new Map(all.map((r) => [r.id, r]));
    const items: Array<Record<string, unknown>> = [];
    for (const id of openIds) {
      const r = byId.get(id);
      if (!r) continue;
      items.push({
        id: r.id,
        name: r.name,
        type: 'file',
        ...(r.parentId && byId.has(r.parentId) ? { parentId: r.parentId } : {}),
        updatedAt: ms(r.updatedAt),
        createdAt: ms(r.createdAt),
        ...(r.archivedAt ? { archived: true } : {}),
        open: true,
        ...(id === activeId ? { active: true } : {}),
      });
    }
    const rest = all
      .filter((r) => !openIds.includes(r.id))
      .sort((a, b) => ms(b.updatedAt) - ms(a.updatedAt))
      .map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        ...(r.parentId ? { parentId: r.parentId } : {}),
        updatedAt: ms(r.updatedAt),
        createdAt: ms(r.createdAt),
        ...(r.archivedAt ? { archived: true } : {}),
      }));
    const combined = [...items, ...rest];
    const out: Record<string, unknown> = {
      teamId: 'local',
      teamName: 'This computer',
      resources: combined.slice(0, limit),
      count: combined.length,
    };
    if (combined.length > limit) {
      out.truncated = true;
      out.truncatedMessage = `Showing first ${limit} of ${combined.length} files and folders. Pass a larger limit (up to 200) to see more.`;
    }
    return { data: out };
  },
});

export const createFile = defineTool({
  name: 'create_file',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    'Create a new file and return its id, name, folder and URL. Pass parentId to create it inside a folder; otherwise it goes at the top level. A new file starts with the tokens of the design system its folder has, if any. Call open_file with the returned id to start working in it.',
  input: z.object({
    cloneFileId: z.string().optional().describe('Optional id of a file to copy. The new file starts as a copy of it.'),
    name: z.string().optional().describe('Optional display name for the new file.'),
    parentId: folderParam.optional().describe('Optional id of the folder to create the file in (list_resources finds folder ids). Defaults to the top level.'),
  }),
  async run(call) {
    const name = cleanResourceName(call.args.name) || randomName();
    const parentId = folderArg(call, call.args.parentId);
    let cloneFrom;
    if (call.args.cloneFileId) {
      const ref = parseFileReference(call.args.cloneFileId);
      if (!ref || !call.env.store.has(ref.fileId)) throw new ToolError('Failed to create file');
      const source = await call.env.hub.get(ref.fileId);
      await source.flush();
      cloneFrom = source.doc;
    }
    const doc = await call.env.store.create({ name, cloneFrom, parentId });
    call.env.hub.adopt(doc);
    await call.env.designSystems.start(doc.id, cloneFrom?.id);
    call.env.resourcesChanged();
    return { data: { fileId: doc.id, name: doc.name, ...(parentId ? { parentId } : {}), url: editorUrl(call, doc.id) } };
  },
});

export const renameResource = defineTool({
  name: 'rename_resource',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    'Renames a file or folder as shown in the file browser. Surrounding whitespace is trimmed and names are capped at 500 characters; an empty name changes nothing. The response echoes the saved name and the resource type.',
  input: z.object({
    resourceId: z.string().describe('Id of the file or folder.'),
    name: z.string().describe('The new name.'),
  }),
  async run(call) {
    const id = String(call.args.resourceId);
    const entry = call.env.store.get(id);
    if (!entry) throw new ToolError(`Resource not found: ${id}`);
    let name: string;
    try {
      name = await call.env.hub.rename(call.actor, id, String(call.args.name ?? ''));
    } catch {
      throw new ToolError(`Couldn't rename "${entry.name}". Please try again.`);
    }
    call.env.resourcesChanged();
    return { data: { resourceId: id, name, type: entry.type } };
  },
});

export const createFolder = defineTool({
  name: 'create_folder',
  scope: 'app',
  annotations: { destructiveHint: false },
  description:
    'Create a folder in the file browser and return its id, name and folder. Pass parentId to nest it inside another folder; otherwise it goes at the top level. Names are trimmed and capped at 500 characters. Fill it with create_file({ parentId }) or move_resources.',
  input: z.object({
    name: z.string().optional().describe('Optional display name. Defaults to "Untitled folder".'),
    parentId: folderParam.optional().describe('Optional id of the folder to create it in (list_resources finds folder ids). Defaults to the top level.'),
  }),
  async run(call) {
    const parentId = folderArg(call, call.args.parentId);
    const entry = await storeCall(() => call.env.store.createFolder(String(call.args.name ?? ''), parentId));
    call.env.resourcesChanged();
    return { data: { folderId: entry.id, name: entry.name, ...(entry.parentId ? { parentId: entry.parentId } : {}) } };
  },
});

export const moveResources = defineTool({
  name: 'move_resources',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    'Move files and folders into another folder, or to the top level with parentId "root". A folder moves with everything inside it, so pass a folder or items inside it, not both. Every id is checked first: if any of them can\'t move (unknown, or a folder moving into itself), nothing moves. Returns the moved items; items already in that folder are listed separately and left as they are.',
  input: z.object({
    resourceIds: z.array(z.string()).min(1).describe('Ids of the files and folders to move (list_resources finds them).'),
    parentId: folderParam.describe('Id of the folder to move them into, or "root" for the top level.'),
  }),
  async run(call) {
    const parentId = folderArg(call, call.args.parentId);
    const { moved, unchanged } = await storeCall(() => call.env.store.moveResources(call.args.resourceIds, parentId));
    if (moved.length) call.env.resourcesChanged();
    return { data: { moved: moved.map(describeResource), ...(unchanged.length ? { alreadyInFolder: unchanged.map(describeResource) } : {}) } };
  },
});

export const archiveResources = defineTool({
  name: 'archive_resources',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    'Archive files and folders: they leave the file browser for its Archive, where the user can restore them or delete them for good. Archiving a folder archives everything inside it. Nothing is deleted; unarchive_resources brings items back, and list_resources only shows them with includeArchived. Every id is checked first: if one is unknown, nothing is archived. Returns the archived items (items archived already are listed separately).',
  input: z.object({
    resourceIds: z.array(z.string()).min(1).describe('Ids of the files and folders to archive (list_resources finds them).'),
  }),
  async run(call) {
    const { archived, unchanged } = await storeCall(() => call.env.store.archive(call.args.resourceIds));
    if (archived.length) call.env.resourcesChanged();
    return { data: { archived: archived.map(describeResource), ...(unchanged.length ? { alreadyArchived: unchanged.map(describeResource) } : {}) } };
  },
});

export const unarchiveResources = defineTool({
  name: 'unarchive_resources',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    "Bring archived files and folders back into the file browser. Unarchiving a folder brings back everything inside it. An item whose folder is still archived (and isn't being unarchived too) moves to the top level. Every id is checked first: if one of them isn't archived, nothing changes. Returns the items with the folder each one ended up in.",
  input: z.object({
    resourceIds: z.array(z.string()).min(1).describe('Ids of archived files and folders (list_resources({ includeArchived: true }) finds them).'),
  }),
  async run(call) {
    const restored = await storeCall(() => call.env.store.unarchive(call.args.resourceIds));
    call.env.resourcesChanged();
    return { data: { unarchived: restored.map(describeResource) } };
  },
});

export const getGuide = defineTool({
  name: 'get_guide',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description: `Read a detailed guide. Call with topic "paper-mcp-instructions" before using the other tools for best results. Other topics: ${GUIDES.slice(1)
    .map((g) => `"${g.topic}"`)
    .join(', ')}.`,
  input: z.object({
    topic: z
      .string()
      .describe(`Guide to read. Available topics:\n${GUIDES.map((g) => `"${g.topic}" — ${g.description}`).join('\n')}`),
  }),
  async run(call) {
    const topic = String(call.args.topic);
    const guide = GUIDES.find((g) => g.topic === topic);
    if (!guide) {
      return { content: [{ type: 'text', text: `Unknown guide topic: "${topic}". Available topics: ${GUIDES.map((g) => g.topic).join(', ')}` }] };
    }
    const content = guide.content(call.env);
    return { content: [{ type: 'text', text: content }] };
  },
});

// ---- pages -----------------------------------------------------------------


export const createPage = defineTool({
  name: 'create_page',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    "Add a page right after the page the user is viewing and return its id (reorder with arrange_pages). The user's view does not change; pass the returned pageId to other tools to work on the new page.",
  input: z.object({
    name: z.string().optional().describe('Display name for the page list. Defaults to "Page N".'),
    icon: iconParam.optional(),
  }),
  async run(call) {
    const live = call.live;
    const after = activePageId(call);
    const page = live.transact(call.actor, 'create_page', (tx) =>
      createPageIn(tx, { name: call.args.name ? String(call.args.name) : undefined, icon: (call.args.icon as string | undefined) ?? null, afterId: after })
    );
    return { data: { pageId: page.id, name: page.name, icon: page.icon } };
  },
});

export const updatePages = defineTool({
  name: 'update_pages',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'Rename pages, change their icons, canvas color and/or ruler guides, several at once. Does not change which page the user is viewing.',
  input: z.object({
    updates: z
      .array(
        z.object({
          pageId: z.string().describe('Page to update.'),
          name: z.string().optional().describe('New display name.'),
          icon: iconParam.nullable().optional().describe('New icon, or null to restore the default icon.'),
          canvasColor: z
            .string()
            .nullable()
            .optional()
            .describe("OpenPaper extension: the color of the canvas behind the page's artboards (any CSS color), or null for the editor's default."),
          guides: z
            .object({ x: z.array(z.number()).default([]).describe('Vertical lines.'), y: z.array(z.number()).default([]).describe('Horizontal lines.') })
            .nullable()
            .optional()
            .describe('OpenPaper extension: the ruler guides on the page, in canvas px. Replaces the ones there (get_basic_info lists them); null removes them all. The user can snap layers to them.'),
        })
      )
      .describe('One entry per page: the page id plus the fields to change.'),
  }),
  async run(call) {
    const live = call.live;
    const items = call.args.updates as Array<{ pageId: string; name?: string; icon?: string | null; canvasColor?: string | null; guides?: RulerGuides | null }>;
    if (!items.length) throw new ToolError('No updates provided');
    const updates: Array<{ pageId: string; name: string; icon: string | null; canvasColor?: string; guides?: RulerGuides }> = [];
    const errors: Array<{ pageId: string; error: string }> = [];
    live.transact(call.actor, 'update_pages', (tx) => {
      for (const u of items) {
        if (u.name === undefined && u.icon === undefined && u.canvasColor === undefined && u.guides === undefined) {
          errors.push({ pageId: u.pageId, error: 'Nothing to update: pass name, icon, canvasColor or guides' });
          continue;
        }
        if (u.canvasColor && !CSS_COLOR.test(u.canvasColor.trim())) {
          errors.push({ pageId: u.pageId, error: `"${u.canvasColor}" isn't a CSS color` });
          continue;
        }
        try {
          const next = updatePage(tx, u.pageId, { name: u.name, icon: u.icon, canvasColor: u.canvasColor === undefined ? undefined : u.canvasColor?.trim() || null, guides: u.guides });
          updates.push({
            pageId: next.id,
            name: next.name,
            icon: next.icon && (PAGE_ICONS as readonly string[]).includes(next.icon) ? next.icon : null,
            ...(next.canvasColor ? { canvasColor: next.canvasColor } : {}),
            ...(next.guides ? { guides: next.guides } : {}),
          });
        } catch (error) {
          if (!(error instanceof OpError)) throw error;
          errors.push({ pageId: u.pageId, error: error.message });
        }
      }
    });
    return { data: { updates, ...(errors.length ? { errors } : {}) } };
  },
});

export const arrangePages = defineTool({
  name: 'arrange_pages',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'Reorder the page list and add or remove dividers (visual separators between groups of pages) in one call. Pass the complete new order. If an item is missing, repeated or unknown — which also happens when pages changed since you read the list — the call is rejected and nothing changes. Pages are never deleted and the user stays on their page. Returns the updated page list.',
  input: z.object({
    order: z
      .array(z.union([z.string(), z.object({ type: z.literal('divider') })]))
      .describe(
        'Each page and divider id from get_basic_info, once, in the order you want (leave out dividers you are removing via removeDividerIds). Insert { "type": "divider" } at every spot that should get a new divider.'
      ),
    removeDividerIds: z.array(z.string()).optional().describe('Ids of existing dividers to remove.'),
  }),
  async run(call) {
    const live = call.live;
    const order = call.args.order as Array<string | { type: 'divider' }>;
    try {
      live.transact(call.actor, 'arrange_pages', (tx) => arrangePagesIn(tx, order, (call.args.removeDividerIds as string[] | undefined) ?? []));
    } catch (error) {
      if (error instanceof OpError) throw new ToolError(`${error.message}\nCall get_basic_info for the current page list.`);
      throw error;
    }
    return { data: { pages: describePageList(readerOf(live.doc), activePageId(call)) } };
  },
});

export const duplicatePage = defineTool({
  name: 'duplicate_page',
  scope: 'file',
  annotations: { destructiveHint: false },
  description:
    "OpenPaper extension. Copy a page with everything on it. The copy goes right after the original in the page list, with new node ids; the user's view doesn't change. Returns the new page's id and name (read its contents with get_basic_info({ pageId })).",
  input: z.object({
    pageId: z.string().describe('Page to copy.'),
    name: z.string().optional().describe('Name for the copy. Defaults to the original\'s name with "copy".'),
  }),
  summarize: () => 'Duplicated a page',
  async run(call) {
    const page = call.live.transact(call.actor, 'duplicate_page', (tx) => {
      const copy = duplicatePageIn(tx, String(call.args.pageId));
      return call.args.name?.trim() ? updatePage(tx, copy.id, { name: call.args.name }) : copy;
    });
    return { data: { pageId: page.id, name: page.name } };
  },
});

export const deletePages = defineTool({
  name: 'delete_pages',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description:
    "OpenPaper extension. Delete pages with everything on them, or dividers from the page list. The user can undo it. A file keeps at least one page. Someone viewing a deleted page moves to another one. Only delete pages the user asked you to remove. Returns the page list that's left.",
  input: z.object({
    pageIds: z.array(z.string()).min(1).describe('Ids of the pages (or dividers) to delete, from get_basic_info.'),
  }),
  summarize: (a) => `Deleted ${count(a.pageIds)} page(s)`,
  async run(call) {
    const live = call.live;
    const deleted: string[] = [];
    const errors: Array<{ pageId: string; error: string }> = [];
    live.transact(call.actor, 'delete_pages', (tx) => {
      for (const pageId of new Set(call.args.pageIds)) {
        try {
          deletePage(tx, pageId);
          deleted.push(pageId);
        } catch (error) {
          if (!(error instanceof OpError)) throw error;
          errors.push({ pageId, error: error.message });
        }
      }
    });
    return { data: { deletedPageIds: deleted, pages: describePageList(readerOf(live.doc), activePageId(call)), ...(errors.length ? { errors } : {}) } };
  },
});
