import {
  applyStyles,
  boxOf,
  createSection,
  displayName,
  groupLayers,
  maskLayers,
  OpError,
  pageIdOfNode,
  placer,
  positionOf,
  pxValue,
  readerOf,
  readSvgPaint,
  renameLayer,
  scaleLayer,
  SECTION_SIZE,
  setLayerFlags,
  setLayoutGuides,
  setPlayback,
  setSvgPaint,
  ungroupLayers,
  type LayoutGuide,
  type StyleInput,
  type SvgPaint,
} from '@openpaper/core';
import { z } from 'zod';
import { measured } from './component-tools.ts';
import { layoutFor, record, requireNode, resolvePageId } from './context.ts';
import { styleValue } from './params.ts';
import { count, defineTool, ToolError } from './tool.ts';

/** Layer edits the editor makes outside CSS: grouping, sections, visibility and locks, playback. */

export const groupNodes = defineTool({
  name: 'group_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Wrap layers that share a parent in a new frame, placed where the first of them was. Ids stay valid.
- In a flex layout the frame lays them out the way their parent did (same direction and gap).
- On the canvas or in a freeform frame, the frame is sized to fit them and they keep their positions.
Pass styles to style the frame, e.g. {"padding": "16px", "backgroundColor": "#F4F4F5"}. Returns the new frame's id.
- mask: true uses the lowest of the layers (the first in the layer order) as a mask: the frame takes its place, size and shape, and clips the others to it.`,
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('Layers to group. They must have the same parent.'),
    name: z.string().optional().describe('Layer name for the new frame (default "Group").'),
    styles: z.record(z.string(), styleValue).optional().describe('camelCase CSS for the new frame.'),
    mask: z.boolean().optional().describe('Clip the layers to the shape of the lowest one. Needs two or more layers.'),
  }),
  summarize: (a) => `Grouped ${count(a.nodeIds)} layer(s)`,
  async run(call) {
    const d = call.live.doc;
    const ids = [...new Set(call.args.nodeIds)];
    for (const id of ids) {
      const node = d.nodes[id];
      if (!node) throw new ToolError(`Node not found: ${id}`);
      if (node.component === 'PageRoot') throw new ToolError('A page root node cannot be grouped');
    }
    const styles = call.args.styles as StyleInput | undefined;
    const layout = await layoutFor(call, pageIdOfNode(readerOf(d), ids[0]!));
    const groupId = call.live.transact(call.actor, 'group_nodes', (tx) => {
      if (!call.args.mask) return groupLayers(tx, ids, { label: call.args.name, styles, boxes: measured(layout, ids) });
      const id = maskLayers(tx, ids);
      if (call.args.name) renameLayer(tx, id, call.args.name);
      if (styles) applyStyles(tx, id, styles);
      return id;
    });
    record(call, [groupId], 'write');
    const group = call.live.doc.nodes[groupId]!;
    return { data: { groupId, name: displayName(group), parentId: group.parentId, childIds: group.children } };
  },
});

export const ungroupNodes = defineTool({
  name: 'ungroup_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    "OpenPaper extension. Remove frames but keep what's in them: each frame's children take its place in its parent (keeping their positions on a freeform canvas), and the frame is deleted. Only Frame layers can be ungrouped. Returns the ids of the layers that were inside.",
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('Frames to ungroup.'),
  }),
  summarize: (a) => `Ungrouped ${count(a.nodeIds)} layer(s)`,
  async run(call) {
    const d = call.live.doc;
    const frames: string[] = [];
    const errors: Array<{ nodeId: string; error: string }> = [];
    for (const id of new Set(call.args.nodeIds)) {
      const node = d.nodes[id];
      if (!node) errors.push({ nodeId: id, error: `Node not found: ${id}` });
      else if (node.component !== 'Frame' || !node.parentId) errors.push({ nodeId: id, error: `"${displayName(node)}" is a ${node.component}; only frames can be ungrouped` });
      else frames.push(id);
    }
    if (!frames.length) throw new ToolError(errors.map((e) => e.error).join('\n'));
    const childIds = call.live.transact(call.actor, 'ungroup_nodes', (tx) => ungroupLayers(tx, frames));
    record(call, childIds, 'edit');
    return { data: { ungroupedNodeIds: frames, childIds, ...(errors.length ? { errors } : {}) } };
  },
});

export const createSectionTool = defineTool({
  name: 'create_section',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Add a section: a named area of the canvas that keeps artboards together (a flow, a feature, a set of explorations).
- Pass nodeIds to put it around existing artboards. They must stand side by side on the page (or in one section) and stay where they are.
- Without nodeIds it is empty and goes to a free spot. Then add artboards with create_artboard({ sectionId }), or move some in with move_nodes; the section grows as they arrive.
A section can hold other sections, but it can't go inside an artboard. To take one away and keep its artboards, use ungroup_nodes; delete_nodes deletes them too. Change its size and color with update_styles.`,
  input: z.object({
    name: z.string().optional().describe('Section name (default "Section 1", "Section 2", …).'),
    nodeIds: z.array(z.string()).optional().describe('Artboards, layers or sections to put in it.'),
    pageId: z.string().optional().describe('Page for an empty section. Omit to use the page the user is viewing.'),
    styles: z.record(z.string(), styleValue).optional().describe('camelCase CSS, e.g. {"width": "2000px", "height": "1200px", "backgroundColor": "#E8F1FF"}. left and top place it on the canvas.'),
  }),
  summarize: (a) => `Created section${a.name ? ` “${a.name}”` : ''}`,
  async run(call) {
    const reader = readerOf(call.live.doc);
    const nodes = [...new Set(call.args.nodeIds ?? [])].map((id) => requireNode(call, id));
    if (nodes.some((n) => n.component === 'PageRoot')) throw new ToolError('A page root node cannot go into a section');
    const pageId = (nodes[0] && pageIdOfNode(reader, nodes[0].id)) || resolvePageId(call, call.args.pageId);
    const layout = await layoutFor(call, pageId);
    const parentId = nodes[0]?.parentId ?? call.live.doc.pages[pageId]!.rootId;
    const styles = (call.args.styles ?? {}) as StyleInput;
    const size = (k: string) => pxValue(String(styles[k] ?? ''));
    const id = call.live.transact(call.actor, 'create_section', (tx) => {
      const free = placer(tx, parentId, { layout, viewport: call.env.views.viewportFor(call.live.doc.id, pageId) });
      const [width, height] = [size('width') ?? SECTION_SIZE.width, size('height') ?? SECTION_SIZE.height];
      const made = createSection(tx, parentId, {
        label: call.args.name,
        nodeIds: nodes.map((n) => n.id),
        boxes: Object.fromEntries(nodes.map((n) => [n.id, boxOf(tx, n, layout)])),
        ...(nodes.length ? {} : { rect: { ...(size('left') !== null && size('top') !== null ? { x: size('left')!, y: size('top')! } : free.spot(width, height)), width, height } }),
      });
      if (Object.keys(styles).length) {
        // Around artboards, left and top would move them along.
        const { left: _left, top: _top, ...look } = styles;
        applyStyles(tx, made, look);
      }
      return made;
    });
    record(call, [id], 'write');
    const node = call.live.doc.nodes[id]!;
    return { data: { id, name: displayName(node), ...positionOf(readerOf(call.live.doc), node, null), width: pxValue(node.styles.width), height: pxValue(node.styles.height), parentId: node.parentId, childIds: node.children } };
  },
});

interface PropertyUpdate {
  nodeIds: string[];
  isVisible?: boolean;
  isLocked?: boolean;
  loop?: boolean;
  speed?: number;
  layoutGuides?: LayoutGuide[] | null;
  vectorFill?: string | null;
  vectorStroke?: string | null;
  vectorStrokeWidth?: number;
  scale?: number;
}

const layoutGuide = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['columns', 'rows']),
    count: z.number().int().min(1).max(100),
    gutter: z.number().min(0).max(1000).default(20).describe('Space between them, in px.'),
    margin: z.number().min(0).max(5000).default(0).describe('Space at both ends, in px.'),
  }),
  z.object({ type: z.literal('grid'), size: z.number().min(1).max(1000).describe('Side of a square, in px.') }),
]);

export const setNodeProperties = defineTool({
  name: 'set_node_properties',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Change layer settings that aren't CSS, on several layers at once:
- isVisible: false hides a layer, like the eye in the layer list (it stays in the file, marked hidden); true shows it again.
- isLocked: true locks a layer so the user can't select or drag it on the canvas by accident; false unlocks it. Tools still edit locked layers.
- loop and speed: playback of Video and Lottie layers. loop: false plays once; speed 1 is normal (0.1–16).
- layoutGuides: columns, rows and grids drawn over a frame for the user to line layers up with, e.g. [{"type": "columns", "count": 12, "gutter": 20, "margin": 40}]. They don't lay anything out and never show in exports. Replaces the frame's guides; null removes them.
- vectorFill, vectorStroke and vectorStrokeWidth: the colors and line width of an SVG layer's drawing. null takes the fill or the stroke off.
- scale: resize a layer with everything in it (text, borders, radii, gaps, positions) by a factor, e.g. 1.5. To change only the box, set width and height with update_styles instead.`,
  input: z.object({
    updates: z
      .array(
        z.object({
          nodeIds: z.array(z.string()).min(1).describe('Layers that get these settings.'),
          isVisible: z.boolean().optional().describe('Show (true) or hide (false) the layers.'),
          isLocked: z.boolean().optional().describe('Lock (true) or unlock (false) the layers.'),
          loop: z.boolean().optional().describe('Video and Lottie layers: play in a loop (true) or once (false).'),
          speed: z.number().min(0.1).max(16).optional().describe('Video and Lottie layers: playback speed, 1 = normal.'),
          layoutGuides: z.array(layoutGuide).max(8).nullable().optional().describe('Frames: their layout guides, or null for none.'),
          vectorFill: z.string().nullable().optional().describe('SVG layers: color of the filled shapes, or null for no fill.'),
          vectorStroke: z.string().nullable().optional().describe('SVG layers: color of the lines, or null for no stroke.'),
          vectorStrokeWidth: z.number().min(0).max(1000).optional().describe("SVG layers: line width, in the drawing's own units."),
          scale: z.number().min(0.01).max(100).optional().describe('Scale the layers and everything in them by this factor.'),
        })
      )
      .min(1)
      .describe('Each entry applies its settings to a list of layers.'),
  }),
  summarize: (a) => `Changed settings of ${Array.isArray(a.updates) ? a.updates.reduce((s: number, u: { nodeIds?: unknown }) => s + count(u?.nodeIds), 0) : 0} layer(s)`,
  async run(call) {
    const d = call.live.doc;
    const updates: Array<{ nodeId: string; isVisible: boolean; isLocked: boolean; loop?: boolean; speed?: number; layoutGuides?: LayoutGuide[]; vector?: SvgPaint }> = [];
    const errors: Array<{ nodeId: string; error: string }> = [];
    const changed: string[] = [];
    call.live.transact(call.actor, 'set_node_properties', (tx) => {
      for (const u of call.args.updates as PropertyUpdate[]) {
        const flags = u.isVisible !== undefined || u.isLocked !== undefined;
        const playback = u.loop !== undefined || u.speed !== undefined;
        const paint = {
          ...(u.vectorFill !== undefined ? { fill: u.vectorFill } : {}),
          ...(u.vectorStroke !== undefined ? { stroke: u.vectorStroke } : {}),
          ...(u.vectorStrokeWidth !== undefined ? { strokeWidth: u.vectorStrokeWidth } : {}),
        };
        const painted = Object.keys(paint).length > 0;
        for (const nodeId of u.nodeIds) {
          const node = d.nodes[nodeId];
          if (!node) {
            errors.push({ nodeId, error: `Node not found: ${nodeId}` });
            continue;
          }
          if (!flags && !playback && !painted && u.layoutGuides === undefined && u.scale === undefined) {
            errors.push({ nodeId, error: 'Nothing to change: pass isVisible, isLocked, loop, speed, layoutGuides, vectorFill, vectorStroke, vectorStrokeWidth or scale' });
            continue;
          }
          if (node.component === 'PageRoot') {
            errors.push({ nodeId, error: 'The page root has no settings' });
            continue;
          }
          if (playback && node.component !== 'Video' && node.component !== 'Lottie') {
            errors.push({ nodeId, error: `"${displayName(node)}" is a ${node.component}: loop and speed only apply to Video and Lottie layers` });
            continue;
          }
          try {
            if (flags) setLayerFlags(tx, nodeId, { isVisible: u.isVisible, isLocked: u.isLocked });
            if (playback) setPlayback(tx, nodeId, { loop: u.loop, speed: u.speed });
            if (u.layoutGuides !== undefined) setLayoutGuides(tx, nodeId, u.layoutGuides);
            if (painted) setSvgPaint(tx, nodeId, paint);
            if (u.scale !== undefined) scaleLayer(tx, nodeId, u.scale);
          } catch (error) {
            if (!(error instanceof OpError)) throw error;
            errors.push({ nodeId, error: error.message });
            continue;
          }
          changed.push(nodeId);
        }
      }
    });
    const after = call.live.doc;
    for (const nodeId of new Set(changed)) {
      const n = after.nodes[nodeId]!;
      const media = n.component === 'Video' || n.component === 'Lottie';
      updates.push({
        nodeId,
        isVisible: n.isVisible,
        isLocked: !!n.isLocked,
        ...(media ? { loop: n.attrs?.loop !== 'false', speed: Number(n.attrs?.speed ?? 1) || 1 } : {}),
        ...(n.layoutGuides ? { layoutGuides: n.layoutGuides } : {}),
        ...(n.component === 'SVG' && n.svg ? { vector: readSvgPaint(n.svg) } : {}),
      });
    }
    record(call, [...new Set(changed)], 'edit');
    return { data: { updates, ...(errors.length ? { errors } : {}) } };
  },
});
