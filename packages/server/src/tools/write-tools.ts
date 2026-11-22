import {
  appendToSvg,
  applyStyles,
  createArtboard as createArtboardIn,
  deleteLayers,
  displayName,
  duplicateLayer,
  insertHtml,
  moveLayer,
  type MoveTarget,
  type NodeRecord,
  OpError,
  pageIdOfNode,
  pageRootOfNode,
  placer,
  type Placer,
  positionOf,
  pxValue,
  readerOf,
  renameLayer,
  runsText,
  setText,
  type StyleInput,
  type TextRun,
  type Transaction,
  unsupportedRunProps,
} from '@openpaper/core';
import { resolveHtmlAssets } from '../commands.ts';
import { doc, layoutFor, record, resolvePageId, ToolError, type Call, type HandlerResult } from './context.ts';

function live(call: Call) {
  if (!call.live) throw new ToolError('Open an OpenPaper file to use this tool.');
  return call.live;
}

function transact<T>(call: Call, label: string, fn: (tx: Transaction) => T): T {
  return live(call).transact(call.actor, label, fn);
}

/** Run one item's edit; its OpError is reported for that item and the rest go on. */
function each<T>(errors: Array<{ nodeId: string; error: string }>, nodeId: string, edit: () => T): T | undefined {
  try {
    return edit();
  } catch (error) {
    if (!(error instanceof OpError)) throw error;
    errors.push({ nodeId, error: error.message });
    return undefined;
  }
}

function positionFields(call: Call, node: NodeRecord) {
  return positionOf(readerOf(doc(call)), node, null);
}

export async function writeHtml(call: Call): Promise<HandlerResult> {
  const d = doc(call);
  const { html, targetNodeId, mode } = call.args as { html: string; targetNodeId: string; mode: 'insert-children' | 'replace' };
  const target = d.nodes[targetNodeId];
  if (!target) throw new ToolError(`Node not found: ${targetNodeId}`);

  // Writing into an SVG appends markup to the drawing.
  if (mode === 'insert-children' && target.component === 'SVG') {
    transact(call, 'write_html', (tx) => appendToSvg(tx, targetNodeId, html));
    record(call, [targetNodeId], 'edit');
    return { data: { createdNodes: [] } };
  }

  let assets;
  try {
    assets = await resolveHtmlAssets(call.env.assets, html);
  } catch (error) {
    throw new ToolError(`HTML parsing failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const pageId = pageIdOfNode(readerOf(d), target.id);
  const viewport = pageId ? call.env.views.viewportFor(d.id, pageId) : null;
  const result = transact(call, 'write_html', (tx) => {
    const root = pageRootOfNode(tx, targetNodeId);
    return insertHtml(tx, { html, ...assets }, mode === 'replace' ? { replace: targetNodeId } : { into: targetNodeId }, {
      keyframes: 'replace',
      placer: root ? placer(tx, root.id, { viewport }) : undefined,
    });
  });

  const note = await call.env.images.startAll(call, result.generations);
  record(call, result.createdIds, 'write');
  const after = doc(call);
  const createdNodes = result.createdIds
    .map((id) => after.nodes[id])
    .filter((n): n is NodeRecord => !!n)
    .map((n) => ({ id: n.id, name: displayName(n), component: n.component, ...positionFields(call, n) }));
  return {
    data: {
      ...(note ? { note } : {}),
      createdNodes,
      ...(result.keyframesDefined.length ? { keyframesDefined: result.keyframesDefined } : {}),
      ...(result.warnings.length ? { warnings: result.warnings } : {}),
    },
  };
}

export async function createArtboard(call: Call): Promise<HandlerResult> {
  const d = doc(call);
  const pageId = resolvePageId(call, call.args.pageId);
  const page = d.pages[pageId]!;
  const styles = call.args.styles as StyleInput;
  const layout = await layoutFor(call, pageId);
  const viewport = call.env.views.viewportFor(d.id, pageId);
  const { id, generations } = transact(call, 'create_artboard', (tx) =>
    createArtboardIn(tx, page.rootId, {
      name: String(call.args.name ?? 'Artboard'),
      // An agent's artboard lays out the HTML it writes into it, top to bottom.
      styles: { display: 'flex', flexDirection: 'column', ...styles },
      placer: placer(tx, page.rootId, { layout, viewport }),
    })
  );
  const node = doc(call).nodes[id]!;
  const note = await call.env.images.startAll(
    call,
    generations.map((url) => ({ nodeId: id, url }))
  );
  record(call, [id], 'write');
  const pos = positionFields(call, node);
  return {
    data: {
      ...(note ? { note } : {}),
      id,
      name: displayName(node),
      worldX: pos.worldX,
      worldY: pos.worldY,
      width: pxValue(node.styles.width) || null,
      height: pxValue(node.styles.height) || null,
    },
  };
}

export async function updateStyles(call: Call): Promise<HandlerResult> {
  const updatesIn = call.args.updates as Array<{ nodeIds: string[]; styles: StyleInput }>;
  if (!updatesIn.length) throw new ToolError('No updates provided');
  const updates: Array<{ nodeId: string; ignoredStyles?: string[] }> = [];
  const errors: Array<{ nodeId: string; error: string }> = [];
  const generations: Array<{ nodeId: string; url: string }> = [];
  transact(call, 'update_styles', (tx) => {
    for (const u of updatesIn) {
      for (const nodeId of u.nodeIds) {
        const result = each(errors, nodeId, () => applyStyles(tx, nodeId, u.styles));
        if (!result) continue;
        for (const url of result.generations) generations.push({ nodeId, url });
        updates.push({ nodeId, ...(result.ignored.length ? { ignoredStyles: result.ignored } : {}) });
      }
    }
  });
  const note = await call.env.images.startAll(call, generations);
  record(
    call,
    updates.map((u) => u.nodeId),
    'edit'
  );
  return { data: { ...(note ? { note } : {}), updates, ...(errors.length ? { errors } : {}) } };
}

export async function deleteNodes(call: Call): Promise<HandlerResult> {
  const d = doc(call);
  const ids = call.args.nodeIds as string[];
  for (const id of ids) if (!d.nodes[id]) throw new ToolError(`Node not found: ${id}`);
  record(call, ids, 'delete');
  transact(call, 'delete_nodes', (tx) => deleteLayers(tx, ids));
  return { data: { deletedNodeIds: ids } };
}

export async function setTextContent(call: Call): Promise<HandlerResult> {
  const items = call.args.updates as Array<{ nodeId: string; textContent?: string; runs?: Array<{ text: string; styles?: Record<string, string | number> }> }>;
  if (!items.length) throw new ToolError('No updates provided');
  const updates: Array<{ nodeId: string; textContent: string; textRuns?: TextRun[]; ignoredStyles?: string[] }> = [];
  const errors: Array<{ nodeId: string; error: string }> = [];
  transact(call, 'set_text_content', (tx) => {
    for (const { nodeId, runs, textContent } of items) {
      if (runs === undefined && textContent === undefined) errors.push({ nodeId, error: 'Give textContent or runs' });
      else if (runs !== undefined && textContent !== undefined && runsText(runs) !== textContent) {
        errors.push({ nodeId, error: 'textContent differs from the text of runs: give only runs' });
      } else {
        const n = each(errors, nodeId, () => setText(tx, nodeId, runs !== undefined ? { runs } : { text: textContent! }));
        if (!n) continue;
        const ignored = runs ? unsupportedRunProps(runs) : [];
        updates.push({ nodeId, textContent: n.textValue ?? '', ...(n.textRuns ? { textRuns: n.textRuns } : {}), ...(ignored.length ? { ignoredStyles: ignored } : {}) });
      }
    }
  });
  record(
    call,
    updates.map((u) => u.nodeId),
    'edit'
  );
  return { data: { updates, ...(errors.length ? { errors } : {}) } };
}

export async function renameNodes(call: Call): Promise<HandlerResult> {
  const items = call.args.updates as Array<{ nodeId: string; name: string }>;
  if (!items.length) throw new ToolError('No updates provided');
  const updates: Array<{ nodeId: string; name: string }> = [];
  const errors: Array<{ nodeId: string; error: string }> = [];
  transact(call, 'rename_nodes', (tx) => {
    for (const item of items) {
      const name = each(errors, item.nodeId, () => renameLayer(tx, item.nodeId, item.name));
      if (name !== undefined) updates.push({ nodeId: item.nodeId, name });
    }
  });
  record(
    call,
    updates.map((u) => u.nodeId),
    'edit'
  );
  return { data: { updates, ...(errors.length ? { errors } : {}) } };
}

export async function duplicateNodes(call: Call): Promise<HandlerResult> {
  const d = doc(call);
  const items = call.args.nodes as Array<{ id: string; parentId?: string }>;
  if (!items.length) throw new ToolError('No node IDs provided');
  for (const item of items) if (!d.nodes[item.id]) throw new ToolError(`Node not found: ${item.id}`);
  const firstPage = pageIdOfNode(readerOf(d), items[0]!.id);
  const layout = await layoutFor(call, firstPage);
  const viewport = firstPage ? call.env.views.viewportFor(d.id, firstPage) : null;

  const results = transact(call, 'duplicate_nodes', (tx) => {
    const placers = new Map<string, Placer>();
    const placerFor = (rootId: string) => placers.get(rootId) ?? placers.set(rootId, placer(tx, rootId, { layout, viewport })).get(rootId)!;
    return items.map((item) => {
      const root = pageRootOfNode(tx, item.parentId ?? item.id);
      const { rootId, idMap } = duplicateLayer(tx, item.id, { parentId: item.parentId, placer: root ? placerFor(root.id) : undefined, layout });
      // descendantIdMap leaves out the copied layer itself.
      const descendantIdMap = { ...idMap };
      delete descendantIdMap[item.id];
      return { sourceId: item.id, newId: rootId, idMap: descendantIdMap };
    });
  });
  record(
    call,
    results.map((r) => r.newId),
    'write'
  );
  const after = doc(call);
  return {
    data: {
      duplicatedNodes: results.map((r) => {
        const n = after.nodes[r.newId]!;
        return { sourceId: r.sourceId, newId: r.newId, name: displayName(n), component: n.component, ...positionFields(call, n), descendantIdMap: r.idMap };
      }),
    },
  };
}

type Move = { nodeId: string; before?: string; after?: string; parentId?: string; index?: number };

export async function moveNodes(call: Call): Promise<HandlerResult> {
  const d0 = doc(call);
  const first = d0.nodes[(call.args.moves as Move[])[0]?.nodeId ?? ''];
  const layout = first ? await layoutFor(call, pageIdOfNode(readerOf(d0), first.id)) : null;
  const moves: Array<{ nodeId: string; parentId: string; index: number }> = [];
  const errors: Array<{ nodeId: string; error: string }> = [];
  const affected = new Set<string>();
  transact(call, 'move_nodes', (tx) => {
    for (const m of call.args.moves as Move[]) {
      const oldParentId = tx.getNode(m.nodeId)?.parentId;
      // `root` names the page root of the page the layer is on.
      const parentId = m.parentId === 'root' ? (pageRootOfNode(tx, m.nodeId)?.id ?? m.parentId) : m.parentId;
      const to: MoveTarget = m.before !== undefined ? { before: m.before } : m.after !== undefined ? { after: m.after } : { parentId: parentId!, index: m.index };
      const moved = each(errors, m.nodeId, () => moveLayer(tx, m.nodeId, to, { worldOf: (id) => layout?.[id] }));
      if (!moved) continue;
      moves.push({ nodeId: m.nodeId, parentId: moved.parentId, index: moved.index });
      if (!moved.moved) continue;
      affected.add(moved.parentId);
      if (oldParentId && oldParentId !== moved.parentId) affected.add(oldParentId);
    }
  });
  record(
    call,
    moves.map((m) => m.nodeId),
    'edit'
  );
  const after = doc(call);
  const affectedParents = [...affected].map((id) => ({ parentId: id, childIds: after.nodes[id]?.children ?? [] }));
  return { data: { moves, ...(affectedParents.length ? { affectedParents } : {}), ...(errors.length ? { errors } : {}) } };
}

export async function finishWorkingOnNodes(call: Call): Promise<HandlerResult> {
  const d = doc(call);
  call.env.presence.finish(call.session, d.id, call.args.nodeIds as string[] | undefined);
  return { data: 'OK' };
}
