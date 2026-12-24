import { COMBINE_OPERATIONS, combineShapes, descendantsBfs, displayName, editVector, flattenLayers, pageIdOfNode, parsePath, readerOf, renameLayer, vectorInfo, type Bounds, type CombineOperation } from '@openpaper/core';
import { z } from 'zod';
import { layoutFor, record, requireNode } from './context.ts';
import { count, defineTool, ToolError, type FileCall } from './tool.ts';

/** Vector shapes: one out of several, and the paths they are drawn with. */

/** Where layers and what is in them are laid out, for those whose styles don't say. */
async function boxesOf(call: FileCall, ids: readonly string[]): Promise<(id: string) => Bounds | null> {
  const reader = readerOf(call.live.doc);
  const layout = await layoutFor(call, pageIdOfNode(reader, ids[0]!));
  return (id) => layout?.[id] ?? null;
}

export const combineShapesTool = defineTool({
  name: 'combine_shapes',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Make one SVG layer out of shapes that share a parent: rectangles, ellipses (a border-radius of 50%), SVG layers, and frames that only group shapes. The originals are replaced.
- union: everything they cover. subtract: the lowest one (first in the layer order) with the others cut out of it. intersect: only where all of them overlap. exclude: everything but where they overlap.
- flatten: one SVG layer holding each shape as its own path with its own paint. A single rectangle or ellipse becomes an SVG layer in place and keeps its id, so its path can be edited with set_vector_paths.
The result has the look of the top shape (of the lowest one when subtracting). Text, images and shapes filled with an image or a radial gradient can't be combined. Returns the new layer with its paths.`,
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('The shapes. They must have the same parent; every operation but flatten needs two or more.'),
    operation: z.enum([...COMBINE_OPERATIONS, 'flatten']).describe('How to combine them.'),
    name: z.string().optional().describe('Layer name for the result (default: the operation, e.g. "Union").'),
  }),
  summarize: (a) => `Combined ${count(a.nodeIds)} shape(s)`,
  async run(call) {
    const { nodeIds, operation, name } = call.args;
    const reader = readerOf(call.live.doc);
    for (const id of nodeIds) if (requireNode(call, id).component === 'PageRoot') throw new ToolError('A page root node is not a shape');
    const boxOf = await boxesOf(call, nodeIds);
    const id = call.live.transact(call.actor, 'combine_shapes', (tx) => {
      const made = operation === 'flatten' ? flattenLayers(tx, nodeIds, { boxOf }) : combineShapes(tx, nodeIds, operation as CombineOperation, { boxOf });
      if (name) renameLayer(tx, made, name);
      return made;
    });
    record(call, [id], 'write');
    const node = call.live.doc.nodes[id]!;
    const gone = new Set(nodeIds.flatMap((n) => (n === id || !reader.getNode(n) ? [] : [n, ...descendantsBfs(reader, reader.getNode(n)!).map((d) => d.id)])));
    return { data: { nodeId: id, name: displayName(node), component: node.component, parentId: node.parentId, vector: vectorInfo(node), replacedNodeIds: [...gone] } };
  },
});

export const setVectorPaths = defineTool({
  name: 'set_vector_paths',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Change the shapes an SVG layer draws, point by point, without replacing the layer. get_node_info lists the shapes under vector.paths, each with an index and its outline as path data in the coordinates of the drawing's viewBox. Pass back the ones to change with new path data (d); an empty d removes that shape.
The layer's box follows what is drawn, and everything you didn't change stays where it is on the canvas. For a rectangle or an ellipse, call combine_shapes with operation "flatten" first.`,
  input: z.object({
    nodeId: z.string().describe('The SVG layer.'),
    paths: z
      .array(
        z.object({
          index: z.number().int().min(0).describe('Which shape, from vector.paths of get_node_info.'),
          d: z.string().describe('Its new outline as SVG path data, e.g. "M0 0H24V24Z". Empty removes the shape.'),
        })
      )
      .min(1),
  }),
  summarize: (a) => `Changed ${count(a.paths)} path(s)`,
  async run(call) {
    const { nodeId } = call.args;
    requireNode(call, nodeId);
    const edits = call.args.paths.map(({ index, d }) => {
      const paths = parsePath(d);
      if (d.trim() && !paths.some((p) => p.points.length > 1)) throw new ToolError(`paths[index ${index}].d draws nothing: "${d.slice(0, 60)}". Path data starts with M, e.g. "M0 0H24V24Z".`);
      return { index, paths };
    });
    const box = (await boxesOf(call, [nodeId]))(nodeId);
    const kept = call.live.transact(call.actor, 'set_vector_paths', (tx) => editVector(tx, nodeId, edits, { box }));
    if (!kept) {
      record(call, [], 'write');
      return { data: { nodeId, deleted: true, message: 'Nothing was left to draw, so the layer was deleted.' } };
    }
    record(call, [nodeId], 'edit');
    return { data: { nodeId, vector: vectorInfo(call.live.doc.nodes[nodeId]!) } };
  },
});
