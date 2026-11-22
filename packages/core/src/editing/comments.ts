import { isThreadVisible, LOCAL_USER_ID } from '../model/comments.ts';
import { ulid } from '../model/ids.ts';
import { OpError } from '../model/ops.ts';
import type { Transaction } from '../model/transaction.ts';
import type { CommentMessage, CommentThread } from '../model/types.ts';

/** Comment edits, made as the person using this OpenPaper (`LOCAL_USER_ID`, shown under `userName`). */

function message(text: string, now: number): CommentMessage {
  return { id: ulid(), userId: LOCAL_USER_ID, text, mentions: [], reactions: [], attachments: [], createdAt: now, updatedAt: now };
}

/** Remember the local user's display name, so comment listings can show it. */
function signAs(tx: Transaction, userName: string): void {
  if (tx.getUsers()[LOCAL_USER_ID]?.displayName !== userName) tx.putUser({ userId: LOCAL_USER_ID, displayName: userName });
}

function threadOf(tx: Transaction, id: string): CommentThread {
  const t = tx.getThread(id);
  if (!t || !isThreadVisible(t)) throw new OpError(`Comment thread not found: ${id}`);
  return t;
}

/** Start a thread pinned to a layer (or to the page, at a spot on the canvas). Returns its id. */
export function addComment(tx: Transaction, input: { pageId: string; nodeId: string | null; position: { x: number; y: number }; text: string; userName: string }): string {
  const nodeId = input.nodeId ?? tx.getPage(input.pageId)?.rootId;
  if (!nodeId) throw new OpError('Page not found');
  signAs(tx, input.userName);
  const now = Date.now();
  const id = ulid();
  tx.putThread({
    id,
    pageId: input.pageId,
    nodeId,
    xOffset: input.position.x,
    yOffset: input.position.y,
    status: 'open',
    userId: LOCAL_USER_ID,
    messages: [message(input.text, now)],
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

export function replyToComment(tx: Transaction, threadId: string, text: string, userName: string): void {
  const t = threadOf(tx, threadId);
  signAs(tx, userName);
  const now = Date.now();
  tx.putThread({ ...t, updatedAt: now, messages: [...t.messages, message(text, now)] });
}

export function setCommentStatus(tx: Transaction, threadId: string, status: 'open' | 'resolved'): void {
  const t = threadOf(tx, threadId);
  if (t.status !== status) tx.putThread({ ...t, status, updatedAt: Date.now() });
}
