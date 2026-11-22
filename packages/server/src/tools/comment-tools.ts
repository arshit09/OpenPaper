import { displayName, LOCAL_USER_ID, OpError, setCommentStatus, visibleMessages, visibleThreads, type CommentThread, type PaperDocument } from '@openpaper/core';
import { record } from './context.ts';
import { z } from 'zod';
import { defineTool, ToolError } from './tool.ts';

function displayNameOf(d: PaperDocument, userId: string): string | null {
  return d.users?.[userId]?.displayName ?? null;
}

function nodeContext(d: PaperDocument, t: CommentThread) {
  const node = d.nodes[t.nodeId];
  if (!node) return null;
  if (node.component === 'PageRoot') return { id: node.id, name: '(page root)', component: 'PageRoot' };
  return { id: node.id, name: node.labelIsModified ? node.label : displayName(node), component: node.component };
}

function resolveUser(userId: string | undefined): string | undefined {
  if (userId === 'current-user') return LOCAL_USER_ID;
  return userId;
}

function preview(text: string, length: number): { text: string; truncated: boolean } {
  if (text.length <= length) return { text, truncated: false };
  let cut = text.slice(0, Math.max(0, length - 15));
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return { text: `${cut}... [truncated]`, truncated: true };
}

export const listCommentThreads = defineTool({
  name: 'list_comment_threads',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'Summaries of the comment threads in this file. Each thread is attached to a node and consists of an opening message and its replies; its status is "open" or "resolved". By default only open threads are returned. Fetch a whole conversation with get_comment_thread, and once the design addresses a thread\'s feedback, mark it resolved with set_comment_thread_status.',
  input: z.object({
    pageId: z.string().optional().describe('Only threads on this page. Omit for all pages.'),
    currentPageOnly: z.boolean().optional().describe("Only threads on the user's current page. Ignored when pageId is given."),
    nodeId: z.string().optional().describe('Only threads pinned to this node.'),
    status: z.enum(['open', 'resolved', 'all']).optional().describe('Default "open" (threads still needing action). "resolved" or "all" for others.'),
    search: z.string().optional().describe('Case-insensitive search over author names and message text.'),
    searchScope: z.enum(['first-message', 'all-messages']).optional().describe('Search only first messages, or all messages (default).'),
    participantUserId: z
      .string()
      .optional()
      .describe('Only threads where this user wrote a message. "current-user" means the person using OpenPaper.'),
    threadAuthorUserId: z.string().optional().describe('Only threads started by this user. "current-user" means the person using OpenPaper.'),
    sortField: z.enum(['page', 'createdAt', 'updatedAt']).optional().describe('Sort key (default "page", like the comments panel).'),
    sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction (default "asc").'),
    limit: z.number().int().min(1).max(200).optional().describe('Maximum threads to return (default 50).'),
    offset: z.number().int().min(0).optional().describe('Matching threads to skip (default 0).'),
    previewLength: z.number().int().min(20).max(1000).optional().describe('Maximum characters of each first-message preview (default 240).'),
  }),
  async run(call) {
    const d = call.live.doc;
    const a = call.args;
    const status = (a.status as string | undefined) ?? 'open';
    const viewPage = call.env.views.viewFor(d.id)?.pageId ?? null;
    const pageFilter = (a.pageId as string | undefined) ?? (a.currentPageOnly ? viewPage : undefined);
    const participant = resolveUser(a.participantUserId);
    const author = resolveUser(a.threadAuthorUserId);
    const search = typeof a.search === 'string' ? a.search.trim().toLowerCase() : '';
    const scope = (a.searchScope as string | undefined) ?? 'all-messages';

    let threads = visibleThreads(d).filter((t) => {
      if (pageFilter && t.pageId !== pageFilter) return false;
      if (a.nodeId && t.nodeId !== a.nodeId) return false;
      if (author && t.userId !== author) return false;
      if (participant && !visibleMessages(t).some((m) => m.userId === participant)) return false;
      if (status !== 'all' && t.status !== status) return false;
      if (search) {
        const msgs = visibleMessages(t);
        const parts =
          scope === 'first-message'
            ? [displayNameOf(d, msgs[0]!.userId), msgs[0]!.text]
            : [displayNameOf(d, t.userId), ...msgs.map((m) => displayNameOf(d, m.userId)), ...msgs.map((m) => m.text)];
        if (!parts.filter(Boolean).join('\n').toLowerCase().includes(search)) return false;
      }
      return true;
    });

    const sortField = (a.sortField as string | undefined) ?? 'page';
    const dir = a.sortDirection === 'desc' ? -1 : 1;
    const pageIndex = (pid: string) => {
      const i = d.pageList.findIndex((p) => p.id === pid);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    threads = threads
      .map((t, i) => ({ t, i }))
      .sort((x, y) => {
        if (sortField === 'page') return (pageIndex(x.t.pageId) - pageIndex(y.t.pageId)) * dir || x.t.createdAt - y.t.createdAt || x.i - y.i;
        const key = sortField === 'updatedAt' ? 'updatedAt' : 'createdAt';
        return (x.t[key] - y.t[key]) * dir || x.i - y.i;
      })
      .map((x) => x.t);

    const offset = (a.offset as number | undefined) ?? 0;
    const limit = (a.limit as number | undefined) ?? 50;
    const previewLength = (a.previewLength as number | undefined) ?? 240;
    const page = threads.slice(offset, offset + limit);
    const pinned = new Set<string>();
    const out = page.map((t) => {
      const msgs = visibleMessages(t);
      const first = msgs[0]!;
      const p = preview(first.text, previewLength);
      if (d.nodes[t.nodeId]) pinned.add(t.nodeId);
      return {
        commentThreadId: t.id,
        pageId: t.pageId,
        pageName: d.pages[t.pageId]?.name ?? null,
        nodeId: t.nodeId,
        node: nodeContext(d, t),
        status: t.status,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        messageCount: msgs.length,
        replyCount: Math.max(0, msgs.length - 1),
        authorUserId: t.userId,
        authorDisplayName: displayNameOf(d, t.userId),
        firstMessagePreview: {
          messageId: first.id,
          authorUserId: first.userId,
          authorDisplayName: displayNameOf(d, first.userId),
          text: p.text,
          truncated: p.truncated,
          createdAt: first.createdAt,
          updatedAt: first.updatedAt,
        },
      };
    });
    record(call, [...pinned], 'read');
    const result: Record<string, unknown> = { commentThreads: out, count: threads.length, offset };
    if (offset + out.length < threads.length) {
      result.truncated = true;
      result.truncatedMessage = `Showing ${out.length} of ${threads.length} matching comment threads. Increase offset to see more.`;
    }
    return { data: result };
  },
});

export const getCommentThread = defineTool({
  name: 'get_comment_thread',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'Full details of one comment thread: status, every message with reactions and attachments, the page and the pinned node. Works for any status. Use list_comment_threads first to find thread ids.',
  input: z.object({ commentThreadId: z.string().min(1).describe('Id of the comment thread.') }),
  async run(call) {
    const d = call.live.doc;
    const id = String(call.args.commentThreadId);
    const t = visibleThreads(d).find((x) => x.id === id);
    if (!t) throw new ToolError(`Comment thread not found: ${id}`);
    const msgs = visibleMessages(t);
    if (d.nodes[t.nodeId]) record(call, [t.nodeId], 'read');
    return {
      data: {
        commentThreadId: t.id,
        pageId: t.pageId,
        pageName: d.pages[t.pageId]?.name ?? null,
        nodeId: t.nodeId,
        node: nodeContext(d, t),
        status: t.status,
        xOffset: t.xOffset,
        yOffset: t.yOffset,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        authorUserId: t.userId,
        authorDisplayName: displayNameOf(d, t.userId),
        messageCount: msgs.length,
        replyCount: Math.max(0, msgs.length - 1),
        messages: msgs.map((m) => ({
          messageId: m.id,
          authorUserId: m.userId,
          authorDisplayName: displayNameOf(d, m.userId),
          text: m.text,
          mentions: m.mentions,
          reactions: m.reactions,
          attachments: m.attachments,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
        })),
      },
    };
  },
});

export const listCommentThreadAuthors = defineTool({
  name: 'list_comment_thread_authors',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'People who have commented in this file (opened a thread or replied), each with userId, display name, how many threads and messages they wrote and when they were last active. Use it to look up the userId behind a name for list_comment_threads filters.',
  input: z.object({ pageId: z.string().optional().describe('Only count activity on this page. Omit for all pages.') }),
  async run(call) {
    const d = call.live.doc;
    const pageId = call.args.pageId as string | undefined;
    const stats = new Map<string, { threadsStarted: number; messageCount: number; lastActivityAt: number }>();
    const bump = (userId: string) => {
      let s = stats.get(userId);
      if (!s) {
        s = { threadsStarted: 0, messageCount: 0, lastActivityAt: 0 };
        stats.set(userId, s);
      }
      return s;
    };
    for (const t of visibleThreads(d)) {
      if (pageId && t.pageId !== pageId) continue;
      const a = bump(t.userId);
      a.threadsStarted++;
      a.lastActivityAt = Math.max(a.lastActivityAt, t.createdAt);
      for (const m of visibleMessages(t)) {
        const s = bump(m.userId);
        s.messageCount++;
        s.lastActivityAt = Math.max(s.lastActivityAt, m.updatedAt);
      }
    }
    const authors = [...stats.entries()]
      .map(([userId, s]) => ({ userId, displayName: displayNameOf(d, userId), ...s }))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return { data: { authors, count: authors.length } };
  },
});

export const setCommentThreadStatus = defineTool({
  name: 'set_comment_thread_status',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'Mark a comment thread "resolved" once its feedback is fully addressed in the design, or "open" to reopen it if more work is needed.',
  input: z.object({
    commentThreadId: z.string().min(1).describe('Id of the comment thread.'),
    status: z.enum(['open', 'resolved']).describe('"resolved" when addressed, "open" to reopen.'),
  }),
  async run(call) {
    const live = call.live;
    const id = String(call.args.commentThreadId);
    const status = call.args.status as 'open' | 'resolved';
    try {
      live.transact(call.actor, `Mark comment ${status}`, (tx) => setCommentStatus(tx, id, status));
    } catch (error) {
      if (error instanceof OpError) throw new ToolError(error.message);
      throw error;
    }
    return { data: { commentThreadId: id, status } };
  },
});
