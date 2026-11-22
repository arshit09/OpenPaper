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
import { activePageId, editorUrl, layoutFor, resolvePageId, ToolError, type Call, type HandlerResult } from './context.ts';
import { GUIDE_TOPICS, PAGE_ICONS } from './definitions.ts';
import { guideContent } from './guides.ts';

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

export async function openFile(call: Call): Promise<HandlerResult> {
  const ref = parseFileReference(call.args.fileId);
  if (!ref) throw new ToolError('Could not parse a file ID from the provided value');
  if (!call.env.store.has(ref.fileId)) throw new ToolError(`File not found: ${ref.fileId}`);
  const live = await call.env.hub.get(ref.fileId);
  const sub: Call = { ...call, live };
  const requested = (typeof call.args.pageId === 'string' && call.args.pageId.trim()) || ref.pageId || undefined;
  const pageId = resolvePageId(sub, requested);
  call.env.agentOpenedFile(live.id, requested ?? null, call.actor.name);
  const layout = await layoutFor(sub, pageId);
  return {
    data: basicInfo(readerOf(live.doc), { pageId, activePageId: activePageId(sub), layout, url: editorUrl(call, live.id, pageId) }),
  };
}

export async function listResources(call: Call): Promise<HandlerResult> {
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
}

export async function createFile(call: Call): Promise<HandlerResult> {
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
}

export async function renameResource(call: Call): Promise<HandlerResult> {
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
}

export async function getGuide(call: Call): Promise<HandlerResult> {
  const topic = String(call.args.topic);
  const content = guideContent(topic, () => call.env.images.guide());
  if (content === null) {
    return {
      content: [
        { type: 'text', text: `Unknown guide topic: "${topic}". Available topics: ${GUIDE_TOPICS.map(([t]) => t).join(', ')}` },
      ],
    };
  }
  return { content: [{ type: 'text', text: content }] };
}

// ---- pages -----------------------------------------------------------------

function liveOf(call: Call) {
  if (!call.live) throw new ToolError('Open an OpenPaper file to use this tool.');
  return call.live;
}

export async function createPage(call: Call): Promise<HandlerResult> {
  const live = liveOf(call);
  const after = activePageId(call);
  const page = live.transact(call.actor, 'create_page', (tx) =>
    createPageIn(tx, { name: call.args.name ? String(call.args.name) : undefined, icon: (call.args.icon as string | undefined) ?? null, afterId: after })
  );
  return { data: { pageId: page.id, name: page.name, icon: page.icon } };
}

export async function updatePages(call: Call): Promise<HandlerResult> {
  const live = liveOf(call);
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
}

export async function arrangePages(call: Call): Promise<HandlerResult> {
  const live = liveOf(call);
  const order = call.args.order as Array<string | { type: 'divider' }>;
  try {
    live.transact(call.actor, 'arrange_pages', (tx) => arrangePagesIn(tx, order, (call.args.removeDividerIds as string[] | undefined) ?? []));
  } catch (error) {
    if (error instanceof OpError) throw new ToolError(`${error.message}\nCall get_basic_info for the current page list.`);
    throw error;
  }
  return { data: { pages: describePageList(readerOf(live.doc), activePageId(call)) } };
}

