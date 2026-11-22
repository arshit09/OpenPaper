import {
  arrangePages as arrangePagesIn,
  basicInfo,
  cleanResourceName,
  createPage as createPageIn,
  describePageList,
  OpError,
  parseFileReference,
  readerOf,
  updatePage,
} from '@openpaper/core';
import { activePageId, editorUrl, layoutFor, resolvePageId } from './context.ts';
import { GUIDES } from './guides.ts';
import { z } from 'zod';
import { type Call, defineTool, type FileCall, ToolError } from './tool.ts';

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
      data: basicInfo(readerOf(live.doc), { pageId, activePageId: activePageId(sub), layout, url: editorUrl(call, live.id, pageId) }),
    };
  },
});

export const listResources = defineTool({
  name: 'list_resources',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description:
    'Lists the files and folders on this computer. Every entry carries its type ("file" | "folder") and, unless it sits at the top level, a parentId. Files that are open in an editor come first — `open` = open in some editor tab, `active` = the tab in front of the user — followed by everything else, newest update first.',
  input: z.object({
    limit: z.number().int().min(1).max(200).optional().describe('Maximum number of items to return (default 50).'),
  }),
  async run(call) {
    const limit = (call.args.limit as number | undefined) ?? 50;
    const all = call.env.store.list();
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
  description: "Create a new file and return its id and URL. Call open_file with the returned id to start working in it.",
  input: z.object({
    cloneFileId: z.string().optional().describe('Optional id of a file to copy. The new file starts as a copy of it.'),
    name: z.string().optional().describe('Optional display name for the new file.'),
  }),
  async run(call) {
    const name = cleanResourceName(call.args.name) || randomName();
    let cloneFrom;
    if (call.args.cloneFileId) {
      const ref = parseFileReference(call.args.cloneFileId);
      if (!ref || !call.env.store.has(ref.fileId)) throw new ToolError('Failed to create file');
      const source = await call.env.hub.get(ref.fileId);
      await source.flush();
      cloneFrom = source.doc;
    }
    const doc = await call.env.store.create({ name, cloneFrom });
    call.env.hub.adopt(doc);
    call.env.resourcesChanged();
    return { data: { fileId: doc.id, url: editorUrl(call, doc.id) } };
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
    'Rename pages and/or change their icons, several at once. Does not change which page the user is viewing.',
  input: z.object({
    updates: z
      .array(
        z.object({
          pageId: z.string().describe('Page to update.'),
          name: z.string().optional().describe('New display name.'),
          icon: iconParam.nullable().optional().describe('New icon, or null to restore the default icon.'),
        })
      )
      .describe('One entry per page: the page id plus the fields to change.'),
  }),
  async run(call) {
    const live = call.live;
    const items = call.args.updates as Array<{ pageId: string; name?: string; icon?: string | null }>;
    if (!items.length) throw new ToolError('No updates provided');
    const updates: Array<{ pageId: string; name: string; icon: string | null }> = [];
    const errors: Array<{ pageId: string; error: string }> = [];
    live.transact(call.actor, 'update_pages', (tx) => {
      for (const u of items) {
        if (u.name === undefined && u.icon === undefined) {
          errors.push({ pageId: u.pageId, error: 'Nothing to update: pass name, icon, or both' });
          continue;
        }
        try {
          const next = updatePage(tx, u.pageId, { name: u.name, icon: u.icon });
          updates.push({ pageId: next.id, name: next.name, icon: next.icon && (PAGE_ICONS as readonly string[]).includes(next.icon) ? next.icon : null });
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

