import {
  appendToSvg,
  applyStyles,
  canvasOf,
  createArtboard as createArtboardIn,
  deleteLayers,
  displayName,
  duplicateLayer,
  insertHtml,
  isInInstance,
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
  setTextList,
  settleInSection,
  type StyleInput,
  textLineCount,
  type TextListLine,
  type TextRun,
  type Transaction,
  unsupportedRunProps,
} from '@openpaper/core';
import { resolveHtmlAssets } from '../commands.ts';
import { layoutFor, record, resolvePageId } from './context.ts';
import { z } from 'zod';
import { type Call, count, defineTool, type FileCall, ToolError } from './tool.ts';
import { pageIdParam, styleValue } from './params.ts';


function transact<T>(call: FileCall, label: string, fn: (tx: Transaction) => T): T {
  return call.live.transact(call.actor, label, fn);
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

/** The text of some HTML, tags dropped and spaces collapsed. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function positionFields(call: FileCall, node: NodeRecord) {
  return positionOf(readerOf(call.live.doc), node, null);
}

export const writeHtml = defineTool({
  name: 'write_html',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `IMPORTANT: work in small steps. The user is watching the canvas while you design, so something new should appear every few seconds.
Each call adds one visible piece — a header, a single list row, a group of buttons or a block of text. Build even a simple card in stages: its frame and heading first, then its rows one by one, then its footer.
IMPORTANT: reuse instead of rewriting. <x-paper-clone node-id="1-0" style="..." /> inserts a copy of an existing node and its children, with any style overrides you add. A copy of a component is an instance that follows it.
For lists and grids, write the container once, then add the items one call at a time — or write the first item and copy it with duplicate_nodes.

Markup rules:
- Styles go in style="..." attributes only.
- Prefer the file's design tokens (CSS variables) wherever they exist.
- font-family accepts any Google Font and any font installed on this computer.
- Colors can use any CSS syntax: hex, rgb/rgba, hsl/hsla, oklch, oklab, …
- Lay out with flexbox — display: flex, padding and gap.
- position: absolute is fine for decoration, but never stretch one absolute element over a whole artboard: it would catch the clicks meant for the layers beneath it.
- Not supported: margin, display: inline, display: grid and <table>. Create space with padding and gap.
- display: block suits leaf elements such as text and shapes; containers should use flex.
- Sizing is always border-box.
- For code or indented text, use <pre> or white-space: pre.
- Icons should be SVG or images, never emoji.
- A text element is one paragraph that wraps as a whole. To style part of it, wrap the words in <span>, <b>, <i>, <u>, <a> or <code> with inline styles, e.g. <p style="font-size:14px">Follow <a style="font-weight:600; text-decoration:underline">@geek updates</a> for more</p>. Spans can change color, font family, size, weight, style, letter-spacing, text decoration, text-transform and background color; line height, alignment and width belong to the whole element. A code sample is one <pre> element.
- Give layers names with the layer-name attribute, e.g. <div layer-name="Hero">.
- Local image files need absolute paper-asset:// URLs, e.g. <img src="paper-asset:///C:/Users/me/logo.svg">.
- paper-gen:// URLs create AI-generated images. Only use them if the user asked for generated imagery, and read get_guide({ topic: "image-generation" }) first.
- OpenPaper extension: <x-shader type="MeshGradient" …> adds a GPU shader layer (animated gradients, grain, dithering, glows, image filters). Read get_guide({ topic: "shaders" }) before using it.
- OpenPaper extension, motion: the animation style plays on the canvas, with @keyframes from a <style> element in the same HTML; <video>, <x-lottie src> and <x-embed> (HTML and JavaScript run in a sandbox) add layers that play. Read get_guide({ topic: "animation" }) before adding motion.`,
  input: z.object({
    html: z.string().describe('HTML to turn into design nodes. Standard elements with inline CSS styles (a <style> element may define @keyframes).'),
    targetNodeId: z
      .string()
      .describe('Target node. "insert-children" appends the new nodes inside it; "replace" removes it and puts the new nodes in its place.'),
    mode: z
      .enum(['insert-children', 'replace'])
      .describe('"insert-children": add the new layers inside the target, after its existing children. "replace": put the new layers where the target was and remove the target.'),
  }),
  summarize: (a) => {
    const t = plainText(String(a.html ?? ''));
    return t ? `Wrote “${t.slice(0, 48)}${t.length > 48 ? '…' : ''}”` : 'Wrote HTML';
  },
  async run(call) {
    const d = call.live.doc;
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
      const canvas = canvasOf(tx, targetNodeId);
      return insertHtml(tx, { html, ...assets }, mode === 'replace' ? { replace: targetNodeId } : { into: targetNodeId }, {
        keyframes: 'replace',
        placer: canvas ? placer(tx, canvas.id, { viewport }) : undefined,
      });
    });

    const note = await call.env.images.startAll(call.live, result.generations);
    record(call, result.createdIds, 'write');
    const after = call.live.doc;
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
  },
});

export const createArtboard = defineTool({
  name: 'create_artboard',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `Create an artboard (a top-level frame) on the canvas and return its node id; then add content with write_html({ mode: "insert-children" }).
- Set its size and look with styles. Artboards default to display: "flex", flexDirection: "column".
- The artboard is placed in a free spot on the canvas. Pass pageId to create it on a specific page; omit it to use the page the user is viewing. Pass sectionId to put it in a section, which grows to hold it.
- A paper-gen:// URL in a style such as backgroundImage produces an AI image; use it only on request, after reading get_guide({ topic: "image-generation" }).
- Unless the user gives a size, use a default device size:
  - Desktop: 1440 × 900px
  - Tablet: 768 × 1024px
  - Mobile: 390 × 844px — start it with a status bar: get_guide({ topic: "mobile-status-bar" }) has paste-ready markup; don't draw one by hand.
The device height is only a starting point to show what fits above the fold. When you finish, if content is clipped, switch the artboard to height: "fit-content" with update_styles instead of guessing another fixed height.`,
  input: z.object({
    pageId: pageIdParam.optional(),
    sectionId: z.string().optional().describe('OpenPaper extension: the section (from sections in get_basic_info) to create it in.'),
    name: z.string().describe('Artboard name (shown in the layer tree).'),
    styles: z
      .object({
        width: z.string().describe('Width in whole pixels, e.g. "1440px".'),
        height: z.string().describe('Height in whole pixels, e.g. "900px".'),
      })
      .catchall(styleValue)
      .describe(
        'The artboard\'s CSS as a camelCase object; width and height (whole pixels) are required. If you choose the position yourself, keep 80px of space between artboards. Example: {"width": "390px", "height": "844px", "display": "flex", "flexDirection": "column", "gap": "16px", "backgroundColor": "#FFFFFF"}'
      ),
  }),
  summarize: (a) => `Created artboard “${a.name}”`,
  async run(call) {
    const d = call.live.doc;
    const { sectionId } = call.args;
    if (sectionId && !d.nodes[sectionId]?.isSection) throw new ToolError(d.nodes[sectionId] ? `"${displayName(d.nodes[sectionId])}" is not a section` : `Node not found: ${sectionId}`);
    const pageId = (sectionId && pageIdOfNode(readerOf(d), sectionId)) || resolvePageId(call, call.args.pageId);
    const canvasId = sectionId ?? d.pages[pageId]!.rootId;
    const styles = call.args.styles as StyleInput;
    const layout = await layoutFor(call, pageId);
    const viewport = call.env.views.viewportFor(d.id, pageId);
    const { id, generations } = transact(call, 'create_artboard', (tx) =>
      createArtboardIn(tx, canvasId, {
        name: String(call.args.name ?? 'Artboard'),
        // An agent's artboard lays out the HTML it writes into it, top to bottom.
        styles: { display: 'flex', flexDirection: 'column', ...styles },
        placer: placer(tx, canvasId, { layout, viewport }),
      })
    );
    const node = call.live.doc.nodes[id]!;
    const note = await call.env.images.startAll(
      call.live,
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
  },
});

export const updateStyles = defineTool({
  name: 'update_styles',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `Change styles on one or more nodes — the tool for targeted style edits. Design tokens work as CSS variables. Supports batches.
- Setting top / left on an artboard moves it on the canvas.
- On a Text node with mixed styles, this changes the whole paragraph; styled parts keep their own overrides (change those with set_text_content runs).
- Wherever a URL is accepted, a paper-gen:// URL generates an AI image. Only use it when the user explicitly asked for image generation, and read the "image-generation" guide first.
- Pass an empty string to remove a property.`,
  input: z.object({
    updates: z
      .array(
        z.object({
          nodeIds: z.array(z.string()).describe('Nodes that receive these styles.'),
          styles: z.record(z.string(), styleValue).describe('camelCase CSS properties to set, e.g. {"gap": "12px", "color": "var(--color-text)"}.'),
        })
      )
      .describe('Each entry applies one style object to a list of nodes.'),
  }),
  summarize: (a) => `Restyled ${Array.isArray(a.updates) ? a.updates.reduce((s: number, u: { nodeIds?: unknown }) => s + count(u?.nodeIds), 0) : 0} layer(s)`,
  async run(call) {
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
    const note = await call.env.images.startAll(call.live, generations);
    record(
      call,
      updates.map((u) => u.nodeId),
      'edit'
    );
    return { data: { ...(note ? { note } : {}), updates, ...(errors.length ? { errors } : {}) } };
  },
});

export const deleteNodes = defineTool({
  name: 'delete_nodes',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description:
    'Delete nodes and all of their descendants. IMPORTANT: if you are deleting a node because you think it has the wrong parent, confirm with get_node_info first. A layer inside an instance of a component is hidden instead (hiddenNodeIds): delete it in the component to take it out everywhere.',
  input: z.object({ nodeIds: z.array(z.string()).describe('Ids of the nodes to delete.') }),
  summarize: (a) => `Deleted ${count(a.nodeIds)} layer(s)`,
  async run(call) {
    const d = call.live.doc;
    const ids = call.args.nodeIds as string[];
    for (const id of ids) if (!d.nodes[id]) throw new ToolError(`Node not found: ${id}`);
    record(call, ids, 'delete');
    const reader = readerOf(d);
    const hidden = ids.filter((id) => isInInstance(reader, d.nodes[id]!));
    transact(call, 'delete_nodes', (tx) => deleteLayers(tx, ids));
    const stay = new Set(hidden.filter((id) => call.live.doc.nodes[id]));
    return { data: { deletedNodeIds: ids.filter((id) => !stay.has(id)), ...(stay.size ? { hiddenNodeIds: [...stay] } : {}) } };
  },
});

export const setTextContent = defineTool({
  name: 'set_text_content',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `Change the text of one or more Text nodes (component type "Text" only). Use it instead of write_html replace when only the copy changes. Supports batches.
- textContent sets plain text: any mixed styles in the node are removed.
- runs (OpenPaper extension) sets text with mixed styles in one call: the parts in order, each with optional inline styles that override the node's, e.g. [{ "text": "Made with " }, { "text": "love", "styles": { "color": "#FF3E3E", "fontWeight": "700" } }]. Runs can set color, fontFamily, fontSize, fontWeight, fontStyle, letterSpacing, textDecoration (and its longhands), textUnderlineOffset, textTransform and backgroundColor.
- list (OpenPaper extension) turns every line into an item of a bulleted ("bullet") or numbered ("number") list, or back into plain lines ("none"). Give it alone to keep the text. Never type "•" or "1." yourself.
- textLists does the same line by line, for nested lists or lists between paragraphs: one entry per line, null for a plain line, e.g. [null, { "type": "bullet" }, { "type": "bullet", "level": 1 }]. Without list and textLists every line stays what it was.`,
  input: z.object({
    updates: z
      .array(
        z.object({
          nodeId: z.string().describe('Text node id.'),
          textContent: z.string().optional().describe('New text; line breaks separate lines and list items. Required unless runs or a list is given.'),
          runs: z
            .array(
              z.object({
                text: z.string().describe('Text of this part.'),
                styles: z.record(z.string(), styleValue).optional().describe('Inline styles for this part (camelCase CSS); omit for the node\'s own style.'),
              })
            )
            .optional()
            .describe('OpenPaper extension: the text as styled parts; their texts join to the new text.'),
          list: z.enum(['bullet', 'number', 'none']).optional().describe('OpenPaper extension: make all lines a list of this kind, or plain lines.'),
          textLists: z
            .array(
              z
                .object({
                  type: z.enum(['bullet', 'number']),
                  level: z.number().int().min(0).optional().describe('How deep the item is; 0 (the default) is outermost.'),
                  continued: z.boolean().optional().describe('Goes on with the item above, without a marker.'),
                })
                .nullable()
            )
            .optional()
            .describe('OpenPaper extension: the list item each line is, in order; null for a plain line.'),
        })
      )
      .describe('One entry per text node.'),
  }),
  summarize: (a) => `Edited text in ${count(a.updates)} layer(s)`,
  async run(call) {
    const items = call.args.updates as Array<{
      nodeId: string;
      textContent?: string;
      runs?: Array<{ text: string; styles?: Record<string, string | number> }>;
      list?: 'bullet' | 'number' | 'none';
      textLists?: Array<TextListLine | null>;
    }>;
    if (!items.length) throw new ToolError('No updates provided');
    const updates: Array<{ nodeId: string; textContent: string; textRuns?: TextRun[]; textLists?: Array<TextListLine | null>; ignoredStyles?: string[] }> = [];
    const errors: Array<{ nodeId: string; error: string }> = [];
    transact(call, 'set_text_content', (tx) => {
      for (const { nodeId, runs, textContent, list, textLists } of items) {
        const changesText = runs !== undefined || textContent !== undefined;
        if (!changesText && !list && !textLists) errors.push({ nodeId, error: 'Give textContent or runs' });
        else if (list && textLists) errors.push({ nodeId, error: 'Give list or textLists, not both' });
        else if (runs !== undefined && textContent !== undefined && runsText(runs) !== textContent) {
          errors.push({ nodeId, error: 'textContent differs from the text of runs: give only runs' });
        } else {
          const n = each(errors, nodeId, () => {
            const now = tx.getNode(nodeId);
            const content = runs ?? (changesText ? undefined : now?.textRuns);
            const text = content ? runsText(content) : (textContent ?? now?.textValue ?? '');
            const lines = textLineCount(text);
            if (now && textLists && textLists.length !== lines) throw new OpError(`textLists has ${textLists.length} entries, but the text has ${lines} line(s)`);
            if (changesText || textLists) setText(tx, nodeId, content ? { runs: content } : { text }, textLists);
            if (list) setTextList(tx, [nodeId], list === 'none' ? null : list);
            return tx.getNode(nodeId);
          });
          if (!n) continue;
          const ignored = runs ? unsupportedRunProps(runs) : [];
          updates.push({ nodeId, textContent: n.textValue ?? '', ...(n.textRuns ? { textRuns: n.textRuns } : {}), ...(n.textLists ? { textLists: n.textLists } : {}), ...(ignored.length ? { ignoredStyles: ignored } : {}) });
        }
      }
    });
    record(
      call,
      updates.map((u) => u.nodeId),
      'edit'
    );
    return { data: { updates, ...(errors.length ? { errors } : {}) } };
  },
});

export const renameNodes = defineTool({
  name: 'rename_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: 'Rename layers (the names shown in the layer tree). Names longer than 200 characters are truncated. Supports batches.',
  input: z.object({
    updates: z
      .array(z.object({ nodeId: z.string().describe('Node id.'), name: z.string().describe('New layer name.') }))
      .describe('One entry per node.'),
  }),
  summarize: (a) => `Renamed ${count(a.updates)} layer(s)`,
  async run(call) {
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
  },
});

export const duplicateNodes = defineTool({
  name: 'duplicate_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'Duplicate nodes, including all their descendants. Duplicated artboards are placed in an empty area so they don\'t overlap. Returns the source and new ids plus descendantIdMap, mapping every original descendant id to its copy. A copy of a component is an instance of it. Since you know the source structure, you can edit the copies right away without re-reading them.',
  input: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().describe('Node to duplicate.'),
          parentId: z.string().optional().describe('Where to put the copy. Defaults to the same parent, right after the original.'),
        })
      )
      .describe('Nodes to duplicate.'),
  }),
  summarize: (a) => `Duplicated ${count(a.nodes)} layer(s)`,
  async run(call) {
    const d = call.live.doc;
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
        const canvas = canvasOf(tx, item.parentId ?? tx.getNode(item.id)!.parentId ?? item.id);
        const { rootId, idMap } = duplicateLayer(tx, item.id, { parentId: item.parentId, placer: canvas ? placerFor(canvas.id) : undefined, layout });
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
    const after = call.live.doc;
    return {
      data: {
        duplicatedNodes: results.map((r) => {
          const n = after.nodes[r.newId]!;
          return { sourceId: r.sourceId, newId: r.newId, name: displayName(n), component: n.component, ...positionFields(call, n), descendantIdMap: r.idMap };
        }),
      },
    };
  },
});

type Move = { nodeId: string; before?: string; after?: string; parentId?: string; index?: number };

export const moveNodes = defineTool({
  name: 'move_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `Reorders or reparents existing layers. Ids are preserved, so any ids you already hold stay valid — use this rather than duplicating and deleting, or rewriting HTML, when the content itself isn't changing.
Each move has one of two shapes:
1. Relative to a sibling: { nodeId, before: siblingId } or { nodeId, after: siblingId } — the parent is the sibling's parent.
2. Explicit parent: { nodeId, parentId, index? } — index is the position among the parent's children (0 = first); omit it to append.
Moves run in order, and each sees the result of the previous ones. An artboard moved into a section gets a free spot there, and the section grows to hold it.`,
  input: z.object({
    moves: z
      .array(
        z.union([
          z.object({ nodeId: z.string(), before: z.string() }),
          z.object({ nodeId: z.string(), after: z.string() }),
          z.object({ nodeId: z.string(), parentId: z.string(), index: z.number().int().min(0).optional() }),
        ])
      )
      .min(1)
      .describe('Moves, applied in order.'),
  }),
  summarize: (a) => `Moved ${count(a.moves)} layer(s)`,
  async run(call) {
    const d0 = call.live.doc;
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
        if (oldParentId !== moved.parentId) settleInSection(tx, m.nodeId, layout);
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
    const after = call.live.doc;
    const affectedParents = [...affected].map((id) => ({ parentId: id, childIds: after.nodes[id]?.children ?? [] }));
    return { data: { moves, ...(affectedParents.length ? { affectedParents } : {}), ...(errors.length ? { errors } : {}) } };
  },
});

export const finishWorkingOnNodes = defineTool({
  name: 'finish_working_on_nodes',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description: `You MUST call this when you are done. It removes the "working" indicator from the artboards you edited.
Call it without arguments to release every indicator, or pass artboard ids to release only some — prefer passing ids so you play well with other agents.`,
  input: z.object({
    nodeIds: z.array(z.string()).optional().describe('Specific node ids to release. Omit to release all of your working indicators.'),
  }),
  summarize: () => 'Finished working',
  async run(call) {
    const d = call.live.doc;
    call.env.presence.finish(call.session, d.id, call.args.nodeIds as string[] | undefined);
    return { data: 'OK' };
  },
});
