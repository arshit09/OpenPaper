import { readFile } from 'node:fs/promises';
import {
  basicInfo,
  childrenInfo,
  computedStyles,
  descendantsBfs,
  displayName,
  generateJsx,
  type MatchEntry,
  matchNode,
  nodeInfo,
  type NodeRecord,
  pageIdOfNode,
  primaryImageUrl,
  readerOf,
  selectionInfo,
  subtreeOf,
  treeSummary,
} from '@openpaper/core';
import { assetUrlToPath } from '../media.ts';
import { activePageId, editorUrl, layoutFor, nodeNotFoundLong, record, requireNode, resolvePageId } from './context.ts';
import { z } from 'zod';
import { designSystemNote } from './design-system-tools.ts';
import { type Call, defineTool, type FileCall, type HandlerResult, ToolError } from './tool.ts';
import { pageIdParam, styleValue } from './params.ts';

function generatingCount(call: FileCall, ids: string[]): number {
  const d = call.live.doc;
  const seen = new Set<string>();
  for (const id of ids) {
    for (const n of subtreeOf(readerOf(d), id)) if (n.imageGeneration?.status === 'processing') seen.add(n.id);
  }
  return seen.size;
}

export const getBasicInfo = defineTool({
  name: 'get_basic_info',
  scope: 'file-optional-id',
  annotations: { readOnlyHint: true },
  description: `Essential context about a design: file name, page name, node count, the page's artboards with sizes and canvas positions, the page list, font families in use and a compact list of design tokens. Call this first.
- Without fileId the file the user is viewing is used; without pageId, the page they are viewing.
- designSystem is there when the user set a design system for this file or a folder it is in: read it with get_design_system and follow it.
- worldX/worldY are canvas coordinates. Sizes and positions are null when they depend on layout (fit-content, flex children) that has not been measured.
- pages lists pages (type "page") and dividers (type "divider") in display order. Dividers have no canvas, so their ids can't be used as pageId.
- isActive flags the page currently on the user's screen (this may change mid-task). To work on a different page without moving the user's view, give page-scoped tools (create_artboard, export, get_basic_info) a pageId; node-based tools always operate on the page that contains the node.`,
  input: z.object({ pageId: pageIdParam.optional() }),
  async run(call) {
    const d = call.live.doc;
    const pageId = resolvePageId(call, call.args.pageId);
    const layout = await layoutFor(call, pageId);
    return {
      data: {
        ...basicInfo(readerOf(d), { pageId, activePageId: activePageId(call), layout, url: editorUrl(call, d.id, pageId) }),
        ...(await designSystemNote(call)),
      },
    };
  },
});

export const getSelection = defineTool({
  name: 'get_selection',
  scope: 'file-optional-id',
  annotations: { readOnlyHint: true },
  description:
    'The nodes the user currently has selected: ids, names, component types, sizes, positions and the artboard each belongs to. Without fileId the file the user is viewing is used.',
  input: z.object({}),
  async run(call) {
    const d = call.live.doc;
    const view = call.env.views.viewFor(d.id);
    const ids = (view?.selection ?? []).filter((id) => d.nodes[id]);
    const layout = await layoutFor(call, view?.pageId ?? null);
    record(call, ids, 'read');
    return { data: selectionInfo(readerOf(d), ids, layout) };
  },
});

export const getNodeInfo = defineTool({
  name: 'get_node_info',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description: `Details about one node: size, visibility, lock state, parent, child ids, text (Text nodes), canvas position (worldX/worldY) and position inside its parent (x/y).
- Nodes with an AI-generated image also report imageGeneration: status is "processing", "ready" or "error", and output is "raster" or "svg". Call again later to see whether generation is done.
- Text with mixed styles (a bold word, a link) also reports textRuns: the text in order, each part with the inline styles that override the node's own. Text with lists reports textLists: one entry per line, null for a plain line.
- Frames with layout guides (columns, rows, a grid) also report layoutGuides, and SVG layers report vector: the drawing's fill, stroke, strokeWidth and paths. set_node_properties changes the guides and paint, set_vector_paths the points.
- Positions are null when they depend on layout that has not been measured.`,
  input: z.object({ nodeId: z.string().describe('Id of the node to inspect.') }),
  async run(call) {
    const d = call.live.doc;
    const node = requireNode(call, call.args.nodeId);
    const layout = await layoutFor(call, pageIdOfNode(readerOf(d), node.id));
    record(call, [node.id], 'read');
    return { data: nodeInfo(readerOf(d), node, layout) };
  },
});

export const getChildren = defineTool({
  name: 'get_children',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description: `The direct children of a node: ids, names, component types, how many children each has, canvas position (worldX/worldY) and position inside the parent (x/y).
- Positions are null when they depend on layout that has not been measured.
- Errors if the node does not exist.`,
  input: z.object({ nodeId: z.string().describe('Id of the parent node.') }),
  async run(call) {
    const d = call.live.doc;
    const node = requireNode(call, call.args.nodeId, nodeNotFoundLong(call.args.nodeId, 'Use get_tree_summary or get_selection to discover valid node IDs.'));
    const layout = await layoutFor(call, pageIdOfNode(readerOf(d), node.id));
    record(call, [node.id], 'read');
    return { data: childrenInfo(readerOf(d), node, layout) };
  },
});

export const getTreeSummary = defineTool({
  name: 'get_tree_summary',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description: `A compact, indented outline of a subtree.
- One line per node with its component type, name, id and size; sizes show "?" when they depend on unmeasured layout.
- Far cheaper than get_jsx — use it to orient yourself before reading specific nodes.
- Errors if the node does not exist.`,
  input: z.object({
    nodeId: z.string().describe('Id of the root node.'),
    depth: z.number().optional().describe('How many levels to show (default 3, max 10). Deeper nodes appear as a child count.'),
  }),
  summarize: () => 'Read layer structure',
  async run(call) {
    const d = call.live.doc;
    const node = requireNode(
      call,
      call.args.nodeId,
      nodeNotFoundLong(call.args.nodeId, 'Use get_selection to find selected nodes, or get_children on an artboard to explore the hierarchy.')
    );
    const layout = await layoutFor(call, pageIdOfNode(readerOf(d), node.id));
    record(call, [node.id], 'read');
    return { data: treeSummary(readerOf(d), node, call.args.depth, layout) };
  },
});

export const getScreenshot = defineTool({
  name: 'get_screenshot',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'Capture a node as an image (base64 JPEG), automatically capped to fit model size limits. The default scale of 1 is enough to check layout, spacing and color; use scale 2 only to read small text or inspect fine detail. For more resolution, capture child nodes instead.',
  input: z.object({
    nodeId: z.string().describe('Id of the node to capture.'),
    scale: z.number().optional().describe('1 (default) for layout checks; 2 to read small text or fine detail.'),
    animationTime: z
      .number()
      .min(0)
      .optional()
      .describe('OpenPaper extension: show animations this many milliseconds after they start. Omit for the settled design.'),
  }),
  summarize: () => 'Looked at the design',
  async run(call) {
    const d = call.live.doc;
    const id: string = call.args.nodeId;
    const node = d.nodes[id];
    if (!node) return { content: [{ type: 'text', text: nodeNotFoundLong(id) }], isError: true };
    if (node.component === 'PageRoot') {
      return {
        content: [
          {
            type: 'text',
            text: 'Cannot screenshot a page root node. Screenshot an artboard instead; use get_basic_info to list the artboards on the page.',
          },
        ],
        isError: true,
      };
    }
    const scale = typeof call.args.scale === 'number' && call.args.scale >= 2 ? 2 : 1;
    const animationTime = typeof call.args.animationTime === 'number' && call.args.animationTime >= 0 ? call.args.animationTime : null;
    const generating = generatingCount(call, [id]);
    try {
      const shot = await call.env.render.screenshot(d, id, scale, animationTime);
      record(call, [id], 'read');
      const content: NonNullable<Extract<HandlerResult, { content: unknown }>['content']> = [
        { type: 'image', data: shot.data, mimeType: shot.mimeType },
      ];
      if (shot.resized) content.push({ type: 'text', text: `Note: Image was resized to ${shot.width}x${shot.height}px to fit size limits.` });
      if (generating) {
        content.push({
          type: 'text',
          text: `Note: ${generating} image(s) are still generating; the capture may show placeholders. Poll get_node_info and retry once they are ready.`,
        });
      }
      return { content };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to capture screenshot of node "${id}": ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  },
});

export const getJsx = defineTool({
  name: 'get_jsx',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'JSX for a node and its descendants, styled with Tailwind classes (default, with inline fallbacks) or with inline styles.',
  input: z.object({
    nodeId: z.string().describe('Id of the root node.'),
    format: z
      .enum(['tailwind', 'inline-styles'])
      .optional()
      .describe('"tailwind" (default) uses Tailwind classes with inline fallbacks; "inline-styles" uses only inline styles.'),
    includeNodeIds: z
      .boolean()
      .optional()
      .describe('Add an id attribute with the node id to every element (default true) so you can target nodes. Pass false when exporting clean code for a codebase.'),
    includeRootPositioning: z
      .boolean()
      .optional()
      .describe("Keep the root element's absolute canvas position (position/top/left/right/bottom). Default false, so the JSX is portable."),
  }),
  summarize: () => 'Read code',
  async run(call) {
    const d = call.live.doc;
    const id: string = call.args.nodeId;
    if (!d.nodes[id]) throw new ToolError(`Node not found: ${id}`);
    const format = call.args.format ?? 'tailwind';
    try {
      const jsx = await generateJsx(readerOf(d), id, {
        format,
        includeNodeIds: call.args.includeNodeIds ?? true,
        includeRootPositioning: call.args.includeRootPositioning ?? false,
        canonicalize: format === 'tailwind' ? await call.env.tailwind.canonicalizerFor(d.tokens) : undefined,
      });
      record(call, [id], 'read');
      return { data: jsx };
    } catch (error) {
      throw new ToolError(`JSX generation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
});

export const getComputedStyles = defineTool({
  name: 'get_computed_styles',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'The CSS of one or more nodes as a map of nodeId → camelCase style object. Use it for exact values when writing code. Values bound to design tokens appear as var(--token-name).',
  input: z.object({ nodeIds: z.array(z.string()).describe('Ids of the nodes to read.') }),
  async run(call) {
    const d = call.live.doc;
    const reader = readerOf(d);
    const styles: Record<string, Record<string, string> | null> = {};
    const found: string[] = [];
    for (const id of call.args.nodeIds as string[]) {
      const node = d.nodes[id];
      styles[id] = node ? computedStyles(reader, node) : null;
      if (node) found.push(id);
    }
    record(call, found, 'read');
    return { data: { styles } };
  },
});

async function loadImageBytes(call: FileCall, url: string): Promise<{ bytes: Buffer; mimeType: string; originalUrl: string }> {
  const base = call.env.baseUrl();
  if (url.startsWith('/media/')) {
    const path = call.env.media.pathFor(url);
    if (!path) throw new Error('missing');
    const bytes = await readFile(path);
    return { bytes, mimeType: mimeOf(bytes), originalUrl: `${base}${url}` };
  }
  if (url.startsWith('data:')) {
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new Error('bad data uri');
    const bytes = m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!));
    return { bytes, mimeType: m[1]!, originalUrl: url.slice(0, 64) + '…' };
  }
  if (url.startsWith('paper-asset://')) {
    const path = assetUrlToPath(url);
    if (!path) throw new Error('bad path');
    const bytes = await readFile(path);
    return { bytes, mimeType: mimeOf(bytes), originalUrl: url };
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, mimeType: res.headers.get('content-type')?.split(';')[0] ?? mimeOf(bytes), originalUrl: url };
}

function mimeOf(bytes: Buffer): string {
  if (bytes[0] === 0x89) return 'image/png';
  if (bytes[0] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  if (bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('utf8', 0, 256).includes('<svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

export const getFillImage = defineTool({
  name: 'get_fill_image',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    "Returns a node's image fill as a base64 JPEG (downscaled to stay within API limits) plus metadata including the source URL of the full-resolution file. A missing node is an error; nodes without an image fill, SVG nodes (read those with get_jsx) and images still being generated return an explanatory message instead.",
  input: z.object({ nodeId: z.string().describe('Id of the node with the image fill.') }),
  async run(call) {
    const d = call.live.doc;
    const id: string = call.args.nodeId;
    const node = d.nodes[id];
    if (!node) return { content: [{ type: 'text', text: nodeNotFoundLong(id) }], isError: true };
    if (node.imageGeneration?.status === 'processing') {
      return { content: [{ type: 'text', text: `Node "${id}" is still generating an image. Poll get_node_info to know when it completes.` }] };
    }
    if (node.component === 'SVG') {
      return { content: [{ type: 'text', text: `Node "${id}" is an SVG, not an image fill. Use get_jsx to read the drawing.` }] };
    }
    const url = primaryImageUrl(node);
    if (!url || node.styles.backgroundImage === 'none') {
      return { content: [{ type: 'text', text: `Node "${id}" exists but does not have an image fill.` }] };
    }
    try {
      const { bytes, mimeType, originalUrl } = await loadImageBytes(call, url);
      const encoded = await call.env.render.encodeForModel(bytes, mimeType);
      record(call, [id], 'read');
      const meta: Record<string, unknown> = { originalUrl, mimeType: encoded.mimeType, width: encoded.width, height: encoded.height };
      if (url.startsWith('/media/')) meta.localPath = call.env.media.pathFor(url);
      if (encoded.resized) meta.note = 'Image was resized to fit size limits.';
      return {
        content: [
          { type: 'image', data: encoded.data, mimeType: encoded.mimeType },
          { type: 'text', text: JSON.stringify(meta) },
        ],
      };
    } catch {
      return { content: [{ type: 'text', text: `Failed to fetch image from node "${id}". The image URL may be expired or inaccessible.` }], isError: true };
    }
  },
});

export const findNodes = defineTool({
  name: 'find_nodes',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'Search for nodes by style, by text, or both — handy for locating every use of a color, token or phrase before changing them all. The whole file is searched unless you narrow it with pageId (a single page) or nodeId (a node plus its descendants; takes precedence over pageId). Pass `filters`, `textValue`, or both (all must match). Filters are { styleName, styleValue }: names are case-insensitive and dash-insensitive (background-color = backgroundColor); values are case-insensitive with `*` as a wildcard anchored to the whole value ("8px", "var(--color-*)", "*Inter*"). Color values match the same color in any notation, colors inside compound values, and color tokens that resolve to it. Returns up to 200 nodes with what matched.',
  input: z
    .object({
      pageId: z.string().optional().describe('Search only this page. Omit (with nodeId) to search every page.'),
      nodeId: z.string().optional().describe('Search this node and its descendants. Takes priority over pageId.'),
      textValue: z
        .string()
        .optional()
        .describe('Match Text node content (case-insensitive; "*" wildcard anchored to the whole text, e.g. "*sign up*").'),
      filters: z
        .array(
          z
            .object({
              styleName: z.string().optional().describe('CSS property, e.g. "color", "padding", "font-family". Supports "*".'),
              styleValue: z.string().optional().describe('Value or token, e.g. "#3b82f6", "var(--color-primary)", "16px". Supports "*".'),
            })
            .refine((f) => !!(f.styleName || f.styleValue), { message: 'Each filter needs styleName or styleValue.' })
        )
        .min(1)
        .optional()
        .describe('Style matchers that must all match.'),
    })
    .refine((v) => v.textValue !== undefined || (v.filters?.length ?? 0) > 0, { message: 'Provide `textValue` or at least one filter.' }),
  async run(call) {
    const d = call.live.doc;
    const reader = readerOf(d);
    const { nodeId, pageId, textValue } = call.args as { nodeId?: string; pageId?: string; textValue?: string };
    const filters = (call.args.filters ?? []) as Array<{ styleName?: string; styleValue?: string }>;
    let scope: NodeRecord[] = [];
    if (nodeId) {
      const node = d.nodes[nodeId];
      if (!node) throw new ToolError(`Node not found: "${nodeId}". Use get_tree_summary or get_children to discover valid node IDs.`);
      scope = [node, ...descendantsBfs(reader, node)];
    } else if (pageId) {
      const id = resolvePageId(call, pageId);
      scope = descendantsBfs(reader, d.nodes[d.pages[id]!.rootId]!);
    } else {
      for (const item of d.pageList) {
        if (item.type !== 'page') continue;
        const page = d.pages[item.id];
        const root = page ? d.nodes[page.rootId] : undefined;
        if (root) scope.push(...descendantsBfs(reader, root));
      }
    }
    const hits: Array<{ id: string; name: string; component: string; matched: MatchEntry[] }> = [];
    let truncated = false;
    for (const node of scope) {
      if (node.component === 'PageRoot') continue;
      const matched = matchNode(node, computedStyles(reader, node), filters, textValue, d.tokens);
      if (!matched) continue;
      if (hits.length >= 200) {
        truncated = true;
        break;
      }
      hits.push({ id: node.id, name: displayName(node), component: node.component, matched });
    }
    record(
      call,
      hits.map((h) => h.id),
      'read'
    );
    const out: Record<string, unknown> = { nodes: hits, count: hits.length };
    if (truncated) {
      out.truncated = true;
      out.truncatedMessage = 'Stopped at the first 200 matches; narrow your filters to see more.';
    }
    return { data: out };
  },
});

export const getFontFamilyInfo = defineTool({
  name: 'get_font_family_info',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description:
    'Check whether font families are available (installed on this computer or on Google Fonts) and list every weight and style they offer. Call before your first typographic styling in a session.',
  input: z.object({ familyNames: z.array(z.string()).describe('Font family names to look up, e.g. ["Inter", "Fraunces"].') }),
  async run(call) {
    return { data: await call.env.fonts.familyInfo(call.args.familyNames as string[]) };
  },
});
