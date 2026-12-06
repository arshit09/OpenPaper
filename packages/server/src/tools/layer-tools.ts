import { displayName, groupLayers, OpError, setLayerFlags, setPlayback, ungroupLayers, type StyleInput } from '@openpaper/core';
import { z } from 'zod';
import { record } from './context.ts';
import { styleValue } from './params.ts';
import { count, defineTool, ToolError } from './tool.ts';

/** Layer edits the editor makes outside CSS: grouping, visibility and locks, playback. */

export const groupNodes = defineTool({
  name: 'group_nodes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Wrap layers that share a parent in a new frame, placed where the first of them was. Ids stay valid.
- In a flex layout the frame lays them out the way their parent did (same direction and gap).
- On the canvas or in a freeform frame, the frame is sized to fit them and they keep their positions.
Pass styles to style the frame, e.g. {"padding": "16px", "backgroundColor": "#F4F4F5"}. Returns the new frame's id.`,
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('Layers to group. They must have the same parent.'),
    name: z.string().optional().describe('Layer name for the new frame (default "Group").'),
    styles: z.record(z.string(), styleValue).optional().describe('camelCase CSS for the new frame.'),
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
    const groupId = call.live.transact(call.actor, 'group_nodes', (tx) =>
      groupLayers(tx, ids, { label: call.args.name, styles: call.args.styles as StyleInput | undefined })
    );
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

type PropertyUpdate = { nodeIds: string[]; isVisible?: boolean; isLocked?: boolean; loop?: boolean; speed?: number };

export const setNodeProperties = defineTool({
  name: 'set_node_properties',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Change layer settings that aren't CSS, on several layers at once:
- isVisible: false hides a layer, like the eye in the layer list (it stays in the file, marked hidden); true shows it again.
- isLocked: true locks a layer so the user can't select or drag it on the canvas by accident; false unlocks it. Tools still edit locked layers.
- loop and speed: playback of Video and Lottie layers. loop: false plays once; speed 1 is normal (0.1–16).`,
  input: z.object({
    updates: z
      .array(
        z.object({
          nodeIds: z.array(z.string()).min(1).describe('Layers that get these settings.'),
          isVisible: z.boolean().optional().describe('Show (true) or hide (false) the layers.'),
          isLocked: z.boolean().optional().describe('Lock (true) or unlock (false) the layers.'),
          loop: z.boolean().optional().describe('Video and Lottie layers: play in a loop (true) or once (false).'),
          speed: z.number().min(0.1).max(16).optional().describe('Video and Lottie layers: playback speed, 1 = normal.'),
        })
      )
      .min(1)
      .describe('Each entry applies its settings to a list of layers.'),
  }),
  summarize: (a) => `Changed settings of ${Array.isArray(a.updates) ? a.updates.reduce((s: number, u: { nodeIds?: unknown }) => s + count(u?.nodeIds), 0) : 0} layer(s)`,
  async run(call) {
    const d = call.live.doc;
    const updates: Array<{ nodeId: string; isVisible: boolean; isLocked: boolean; loop?: boolean; speed?: number }> = [];
    const errors: Array<{ nodeId: string; error: string }> = [];
    const changed: string[] = [];
    call.live.transact(call.actor, 'set_node_properties', (tx) => {
      for (const u of call.args.updates as PropertyUpdate[]) {
        const flags = u.isVisible !== undefined || u.isLocked !== undefined;
        const playback = u.loop !== undefined || u.speed !== undefined;
        for (const nodeId of u.nodeIds) {
          const node = d.nodes[nodeId];
          if (!node) {
            errors.push({ nodeId, error: `Node not found: ${nodeId}` });
            continue;
          }
          if (!flags && !playback) {
            errors.push({ nodeId, error: 'Nothing to change: pass isVisible, isLocked, loop or speed' });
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
      });
    }
    record(call, [...new Set(changed)], 'edit');
    return { data: { updates, ...(errors.length ? { errors } : {}) } };
  },
});
