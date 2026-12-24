import { createComponent, detach, insertInstance, resetInstance, swapInstance } from '../editing/components.ts';
import { insertHtml, type HtmlSource } from '../editing/html.ts';
import { deleteLayers, duplicateLayer, groupLayers, maskLayers, moveLayer, renameLayer, setLayerFlags, setLayoutGuides, setPlayback, setText, setTextList, ungroupLayers } from '../editing/layers.ts';
import { scaleLayer } from '../editing/scale.ts';
import { createSection, settleInSection } from '../editing/sections.ts';
import { combineShapes, editVector, flattenLayers } from '../editing/shapes.ts';
import { setSvgPaint } from '../editing/svg-paint.ts';
import { addComment, localAuthor, replyToComment, setCommentStatus } from '../editing/comments.ts';
import { renameFile } from '../editing/file.ts';
import { addDivider, createPage, deletePage, duplicatePage, updatePage } from '../editing/pages.ts';
import { placer, type Box, type Placer } from '../editing/placement.ts';
import { setShaderFrames, updateShader } from '../editing/shaders.ts';
import { applyStyles } from '../editing/styles.ts';
import { createToken, deleteToken, updateToken } from '../editing/tokens.ts';
import { createSubtree } from '../model/ops.ts';
import { isCanvas } from '../model/layout.ts';
import { canvasOf, pageIdOfNode, pageRootOfNode } from '../model/tree.ts';
import type { Transaction } from '../model/transaction.ts';
import type { LayoutMap } from '../model/types.ts';
import type { Bounds } from '../vector/path.ts';
import type { CommandResult, EditorCommand } from './types.ts';

/** What a command may need from outside the document. */
export interface CommandContext {
  /** Pasted HTML's images and media, resolved before the transaction (insertHtml). */
  html?: Omit<HtmlSource, 'html'>;
  /** The local user's name, for comments. */
  userName: string;
  /** The part of a page the user is looking at, so new layers land in view. */
  viewportFor?: (pageId: string) => Box | null;
}

type Spec<C extends EditorCommand> = {
  /** How the change shows in undo history ("Undo Paste"). */
  label: string | ((cmd: C) => string);
  /** Not on the undo stack (progress the user didn't make as an edit). */
  undoable?: false;
  run(tx: Transaction, cmd: C, ctx: CommandContext): CommandResult<C>;
};

type Specs = { [T in EditorCommand['type']]: Spec<Extract<EditorCommand, { type: T }>> };

/** Places new layers on the canvas that `nodeId` is or is on: in that section, or in the part of the page the user sees. */
function canvasPlacer(tx: Transaction, nodeId: string, ctx: CommandContext, boxes?: Record<string, Bounds>): Placer | undefined {
  const canvas = canvasOf(tx, nodeId);
  const layout = layoutOf(boxes);
  if (canvas?.isSection) return placer(tx, canvas.id, { layout });
  const root = pageRootOfNode(tx, nodeId);
  if (!root) return undefined;
  const pageId = pageIdOfNode(tx, root.id);
  return placer(tx, root.id, { layout, viewport: pageId ? ctx.viewportFor?.(pageId) : null });
}

/** Boxes on the canvas, as the layout they were measured in. */
function layoutOf(boxes: Record<string, Bounds> | undefined): LayoutMap | null {
  return boxes ? Object.fromEntries(Object.entries(boxes).map(([id, b]) => [id, { worldX: b.x, worldY: b.y, x: b.x, y: b.y, width: b.width, height: b.height }])) : null;
}

const COMMANDS: Specs = {
  createNodes: {
    label: 'Create',
    run: (tx, cmd) => ({ ids: cmd.nodes.map((node, i) => createSubtree(tx, cmd.parentId, node, cmd.index === undefined ? undefined : cmd.index + i).id) }),
  },
  insertHtml: {
    label: 'Paste',
    run(tx, cmd, ctx) {
      const src = { html: cmd.html, ...ctx.html };
      // Paste to replace: every target gets its own copy, in its slot and position.
      if (cmd.replaceIds?.length) {
        const ids = cmd.replaceIds.filter((id) => tx.getNode(id)?.parentId).flatMap((id) => insertHtml(tx, src, { replace: id }, { keyframes: 'rename' }).topLevelIds);
        return { ids };
      }
      const result = insertHtml(tx, src, { into: cmd.parentId, index: cmd.index }, {
        // Pasted animations never change the ones already in this file.
        keyframes: 'rename',
        placer: canvasPlacer(tx, cmd.parentId, ctx, cmd.canvas),
        keepLayout: cmd.keepLayout,
        at: cmd.at,
      });
      return { ids: result.topLevelIds };
    },
  },
  updateStyles: {
    label: 'Edit styles',
    run(tx, cmd) {
      for (const u of cmd.updates) for (const id of u.nodeIds) applyStyles(tx, id, u.styles);
      return {};
    },
  },
  setShaderProps: {
    label: 'Edit shader',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) updateShader(tx, id, { preset: cmd.preset, params: cmd.patch });
      return {};
    },
  },
  setShaderFrame: {
    label: 'Shader frame',
    undoable: false,
    run(tx, cmd) {
      setShaderFrames(tx, cmd.frames);
      return {};
    },
  },
  setText: {
    label: 'Edit text',
    run(tx, cmd) {
      setText(tx, cmd.nodeId, cmd.runs?.length ? { runs: cmd.runs } : { text: cmd.text }, cmd.lists);
      return {};
    },
  },
  setTexts: {
    label: 'Replace text',
    run(tx, cmd) {
      for (const i of cmd.items) setText(tx, i.nodeId, i.runs?.length ? { runs: i.runs } : { text: i.text });
      return {};
    },
  },
  setTextList: {
    label: 'Change list',
    run(tx, cmd) {
      setTextList(tx, cmd.nodeIds, cmd.list);
      return {};
    },
  },
  renameLayers: {
    label: 'Rename layers',
    run(tx, cmd) {
      for (const i of cmd.items) renameLayer(tx, i.nodeId, i.name);
      return {};
    },
  },
  rename: {
    label: 'Rename',
    run(tx, cmd) {
      renameLayer(tx, cmd.nodeId, cmd.name);
      return {};
    },
  },
  delete: {
    label: 'Delete',
    run(tx, cmd) {
      deleteLayers(tx, cmd.nodeIds);
      return {};
    },
  },
  move: {
    label: 'Move',
    run(tx, cmd) {
      for (const m of cmd.moves) {
        const from = tx.getNode(m.nodeId)?.parentId;
        moveLayer(tx, m.nodeId, { parentId: m.parentId, index: m.index });
        if (m.styles) applyStyles(tx, m.nodeId, m.styles);
        else if (from !== m.parentId) settleInSection(tx, m.nodeId);
      }
      return {};
    },
  },
  duplicate: {
    label: 'Duplicate',
    run(tx, cmd, ctx) {
      const ids: string[] = [];
      const placers = new Map<string, Placer | undefined>();
      for (const id of cmd.nodeIds) {
        const src = tx.getNode(id);
        if (!src?.parentId) continue;
        const place = cmd.place?.[id];
        const parentId = place?.parentId ?? src.parentId;
        if (!placers.has(parentId)) placers.set(parentId, canvasPlacer(tx, parentId, ctx, cmd.canvas));
        ids.push(duplicateLayer(tx, id, { parentId: place?.parentId, index: place?.index, styles: place?.styles, offset: cmd.offset, placer: placers.get(parentId), layout: layoutOf(cmd.canvas) }).rootId);
      }
      return { ids };
    },
  },
  repeat: {
    label: 'Repeat',
    run(tx, cmd) {
      const ids: string[] = [];
      // Every round goes after the one before it, so the copies stack in reading order.
      const last = new Map<string, string>();
      for (const round of cmd.copies) {
        for (const id of cmd.nodeIds) {
          const parent = tx.getNode(tx.getNode(id)?.parentId ?? '');
          if (!parent || !round[id]) continue;
          const index = round[id].index ?? parent.children.indexOf(last.get(id) ?? id) + 1;
          const copy = duplicateLayer(tx, id, { index, styles: round[id].styles ?? {} }).rootId;
          last.set(id, copy);
          ids.push(copy);
        }
      }
      return { ids };
    },
  },
  scale: {
    label: 'Scale',
    run(tx, cmd) {
      for (const i of cmd.items) scaleLayer(tx, i.nodeId, i.factor, i.styles);
      return {};
    },
  },
  setSvgPaint: {
    label: 'Edit vector',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) setSvgPaint(tx, id, cmd.paint);
      return {};
    },
  },
  combine: {
    label: (cmd) => (cmd.operation === 'flatten' ? 'Flatten' : 'Combine shapes'),
    run(tx, cmd) {
      const boxOf = (id: string) => cmd.boxes?.[id];
      return { ids: [cmd.operation === 'flatten' ? flattenLayers(tx, cmd.nodeIds, { boxOf }) : combineShapes(tx, cmd.nodeIds, cmd.operation, { boxOf })] };
    },
  },
  editVector: {
    label: 'Edit points',
    run(tx, cmd) {
      editVector(tx, cmd.nodeId, cmd.edits, { box: cmd.box });
      return {};
    },
  },
  setLayoutGuides: {
    label: 'Edit layout guides',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) setLayoutGuides(tx, id, cmd.guides);
      return {};
    },
  },
  mask: {
    label: 'Mask',
    run: (tx, cmd) => ({ ids: [maskLayers(tx, cmd.nodeIds)] }),
  },
  setFlags: {
    label: 'Change visibility',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) setLayerFlags(tx, id, { isVisible: cmd.isVisible, isLocked: cmd.isLocked });
      return {};
    },
  },
  setPlayback: {
    label: 'Change playback',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) setPlayback(tx, id, { loop: cmd.loop, speed: cmd.speed });
      return {};
    },
  },
  group: {
    label: 'Group',
    run: (tx, cmd) => ({ ids: [groupLayers(tx, cmd.nodeIds, { label: cmd.label, styles: cmd.styles, ordered: cmd.ordered, boxes: cmd.boxes })] }),
  },
  ungroup: {
    label: 'Ungroup',
    run: (tx, cmd) => ({ ids: ungroupLayers(tx, cmd.nodeIds) }),
  },
  section: {
    label: 'Section',
    run: (tx, cmd, ctx) => ({
      ids: [createSection(tx, cmd.parentId, { nodeIds: cmd.nodeIds, rect: cmd.rect, label: cmd.label, boxes: cmd.boxes, placer: canvasPlacer(tx, cmd.parentId, ctx) })],
    }),
  },
  createComponent: {
    label: 'Create component',
    run: (tx, cmd) => ({ ids: [createComponent(tx, cmd.nodeIds, { name: cmd.name, boxes: cmd.boxes })] }),
  },
  insertInstance: {
    label: 'Insert instance',
    run: (tx, cmd, ctx) => ({
      ids: [insertInstance(tx, cmd.componentId, { parentId: cmd.parentId, index: cmd.index, at: cmd.at, placer: canvasPlacer(tx, cmd.parentId, ctx, cmd.canvas), layout: layoutOf(cmd.canvas) }).rootId],
    }),
  },
  resetInstances: {
    label: 'Reset instance',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) resetInstance(tx, id);
      return {};
    },
  },
  detach: {
    label: 'Detach',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) detach(tx, id);
      return {};
    },
  },
  swapInstances: {
    label: 'Swap instance',
    run(tx, cmd) {
      for (const id of cmd.nodeIds) swapInstance(tx, id, cmd.componentId);
      return {};
    },
  },
  createPage: {
    label: 'Add page',
    run: (tx, cmd) => ({ pageId: createPage(tx, { name: cmd.name }).id }),
  },
  updatePage: {
    label: 'Edit page',
    run(tx, cmd) {
      updatePage(tx, cmd.pageId, { name: cmd.name, icon: cmd.icon, canvasColor: cmd.canvasColor, guides: cmd.guides });
      return {};
    },
  },
  deletePage: {
    label: 'Delete page',
    run(tx, cmd) {
      deletePage(tx, cmd.pageId);
      return {};
    },
  },
  duplicatePage: {
    label: 'Duplicate page',
    run: (tx, cmd) => ({ pageId: duplicatePage(tx, cmd.pageId).id }),
  },
  addDivider: {
    label: 'Add divider',
    run(tx, cmd) {
      addDivider(tx, cmd.afterId);
      return {};
    },
  },
  createToken: {
    label: 'Add token',
    run(tx, cmd) {
      createToken(tx, cmd.token);
      return {};
    },
  },
  updateToken: {
    label: 'Edit token',
    run(tx, cmd) {
      updateToken(tx, cmd.name, { value: cmd.value, newName: cmd.newName });
      return {};
    },
  },
  deleteToken: {
    label: 'Delete token',
    run(tx, cmd) {
      deleteToken(tx, cmd.name);
      return {};
    },
  },
  renameFile: {
    label: 'Rename file',
    run(tx, cmd) {
      renameFile(tx, cmd.name);
      return {};
    },
  },
  createComment: {
    label: 'Comment',
    run: (tx, cmd, ctx) => ({ threadId: addComment(tx, { pageId: cmd.pageId, nodeId: cmd.nodeId, position: cmd.position, text: cmd.text, author: localAuthor(ctx.userName) }) }),
  },
  replyComment: {
    label: 'Reply',
    run(tx, cmd, ctx) {
      replyToComment(tx, cmd.threadId, cmd.text, localAuthor(ctx.userName));
      return {};
    },
  },
  setCommentStatus: {
    label: (cmd) => (cmd.status === 'resolved' ? 'Resolve comment' : 'Reopen comment'),
    run(tx, cmd) {
      setCommentStatus(tx, cmd.threadId, cmd.status);
      return {};
    },
  },
};

function specOf<C extends EditorCommand>(cmd: C): Spec<C> {
  return COMMANDS[cmd.type as C['type']] as unknown as Spec<C>;
}

export function commandLabel(cmd: EditorCommand): string {
  const { label } = specOf(cmd);
  return typeof label === 'string' ? label : label(cmd);
}

export function isUndoable(cmd: EditorCommand): boolean {
  return specOf(cmd).undoable !== false;
}

/** Run an editor command inside a transaction. */
export function runCommand<C extends EditorCommand>(tx: Transaction, cmd: C, ctx: CommandContext): CommandResult<C> {
  return specOf(cmd).run(tx, cmd, ctx);
}
