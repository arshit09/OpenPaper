import {
  canvasOf,
  createComponent,
  detach,
  displayName,
  insertInstance,
  type LayoutMap,
  OpError,
  pageIdOfNode,
  placer,
  type Placer,
  positionOf,
  readerOf,
  resetInstance,
  sizeOf,
  swapInstance,
} from '@openpaper/core';
import { z } from 'zod';
import { layoutFor, record, requireNode, resolvePageId } from './context.ts';
import { count, defineTool, type FileCall, ToolError } from './tool.ts';

/** Components: designs kept in one place, with instances that follow them. */

/** The measured sizes of layers, for the ones whose styles leave their size open. */
export function measured(layout: LayoutMap | null, ids: readonly string[]) {
  return Object.fromEntries(ids.flatMap((id) => (layout?.[id] ? [[id, { x: 0, y: 0, width: layout[id].width, height: layout[id].height }]] : [])));
}

function requireComponent(call: FileCall, id: string) {
  const node = requireNode(call, id);
  if (!node.isComponent) throw new ToolError(`"${displayName(node)}" is not a component. get_basic_info lists the file's components; create_component makes one.`);
  return node;
}

export const createComponentTool = defineTool({
  name: 'create_component',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Make a component: a design kept in one place, with instances that follow it. Use it for whatever repeats (buttons, cards, list rows, navigation) before placing it several times.
- A single frame becomes the component itself and keeps its id. Anything else, or several layers that share a parent, is wrapped in a new frame.
- Give it a short name the user will recognize, such as "Button" or "Product card".
Place instances with create_instances (or duplicate_nodes, or <x-paper-clone node-id> in write_html). Edit the component to change every instance; what was changed on an instance itself stays. A component can hold instances of other components, but not another component.`,
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('The frame to turn into a component, or layers with the same parent.'),
    name: z.string().optional().describe('Name of the component (default: the name of the layer).'),
  }),
  summarize: (a) => `Created component${a.name ? ` “${a.name}”` : ''}`,
  async run(call) {
    const nodes = [...new Set(call.args.nodeIds)].map((id) => requireNode(call, id));
    const ids = nodes.map((n) => n.id);
    const layout = await layoutFor(call, pageIdOfNode(readerOf(call.live.doc), ids[0]!));
    const id = call.live.transact(call.actor, 'create_component', (tx) => createComponent(tx, ids, { name: call.args.name, boxes: measured(layout, ids) }));
    record(call, [id], 'write');
    const node = call.live.doc.nodes[id]!;
    return { data: { id, name: displayName(node), ...sizeOf(node, layout), parentId: node.parentId, childIds: node.children } };
  },
});

export const createInstances = defineTool({
  name: 'create_instances',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Place instances of a component. Returns the id of each and descendantIdMap, from the component's layers to the same layers in the instance, so you can fill them in right away: set_text_content, update_styles and set_node_properties on those ids change only that instance.
Without a parentId an instance goes to a free spot on the page the user is viewing. Which layers an instance has is up to its component: hide one you don't need with set_node_properties; to add, move or delete layers, edit the component, or detach the instance first (update_instances).`,
  input: z.object({
    componentId: z.string().describe('The component (see components in get_basic_info).'),
    instances: z
      .array(
        z.object({
          parentId: z.string().optional().describe('Frame, artboard, section or page root to put it in. Omit for the page itself.'),
          index: z.number().int().min(0).optional().describe('Position among the children (0 = first). Omit to append.'),
          left: z.number().optional().describe('On the canvas or in a freeform frame: x in the parent, in px. Use it with top.'),
          top: z.number().optional().describe('y in the parent, in px.'),
        })
      )
      .min(1)
      .max(200)
      .default([{}])
      .describe('One entry per instance.'),
    pageId: z.string().optional().describe('Page for instances without a parentId. Omit to use the page the user is viewing.'),
  }),
  summarize: (a) => `Placed ${count(a.instances)} instance(s)`,
  async run(call) {
    const main = requireComponent(call, call.args.componentId);
    const reader = readerOf(call.live.doc);
    const pageId = resolvePageId(call, call.args.pageId);
    const rootId = call.live.doc.pages[pageId]!.rootId;
    const places = call.args.instances.map((i) => ({ ...i, parentId: requireNode(call, i.parentId ?? rootId).id }));
    const layouts = new Map<string, LayoutMap | null>();
    for (const id of new Set([main.id, ...places.map((p) => p.parentId)])) {
      const page = pageIdOfNode(reader, id);
      if (page && !layouts.has(page)) layouts.set(page, await layoutFor(call, page));
    }
    const layout = Object.assign({}, ...layouts.values()) as LayoutMap;
    const made = call.live.transact(call.actor, 'create_instances', (tx) => {
      const placers = new Map<string, Placer>();
      return places.map((p) => {
        const canvas = canvasOf(tx, p.parentId);
        if (canvas && !placers.has(canvas.id)) {
          const page = pageIdOfNode(tx, canvas.id);
          placers.set(canvas.id, placer(tx, canvas.id, { layout, viewport: page ? call.env.views.viewportFor(call.live.doc.id, page) : null }));
        }
        return insertInstance(tx, main.id, {
          parentId: p.parentId,
          index: p.index,
          at: p.left !== undefined && p.top !== undefined ? { x: p.left, y: p.top } : undefined,
          placer: canvas ? placers.get(canvas.id) : undefined,
          layout,
        });
      });
    });
    record(
      call,
      made.map((m) => m.rootId),
      'write'
    );
    const after = readerOf(call.live.doc);
    return {
      data: {
        componentId: main.id,
        instances: made.map((m) => {
          const node = after.getNode(m.rootId)!;
          const descendantIdMap = { ...m.idMap };
          delete descendantIdMap[main.id];
          return { id: m.rootId, name: displayName(node), parentId: node.parentId, ...positionOf(after, node, null), descendantIdMap };
        }),
      },
    };
  },
});

export const updateInstances = defineTool({
  name: 'update_instances',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. What to do with instances of components (instanceOf in get_node_info):
- reset: drop what was changed on them (overrides), so they look like their component again. A layer inside an instance works too, for that layer alone.
- detach: turn them into ordinary layers that no longer follow the component. On a component itself, it becomes an ordinary frame again and all its instances are detached.
- swap: make them instances of another component (componentId). They stay where they are and keep changes to layers both components have, matched by name.`,
  input: z.object({
    nodeIds: z.array(z.string()).min(1).describe('Instances (get_node_info on a component lists its instanceIds).'),
    action: z.enum(['reset', 'detach', 'swap']),
    componentId: z.string().optional().describe('For swap: the component to become an instance of.'),
  }),
  summarize: (a) => `${a.action === 'reset' ? 'Reset' : a.action === 'swap' ? 'Swapped' : 'Detached'} ${count(a.nodeIds)} instance(s)`,
  async run(call) {
    const { action, componentId } = call.args;
    if (action === 'swap' && !componentId) throw new ToolError('swap needs the componentId to swap to');
    if (action === 'swap') requireComponent(call, componentId!);
    const errors: Array<{ nodeId: string; error: string }> = [];
    const done = call.live.transact(call.actor, 'update_instances', (tx) =>
      [...new Set(call.args.nodeIds)].filter((id) => {
        try {
          if (action === 'reset') resetInstance(tx, id);
          else if (action === 'detach') detach(tx, id);
          else swapInstance(tx, id, componentId!);
          return true;
        } catch (error) {
          if (!(error instanceof OpError)) throw error;
          errors.push({ nodeId: id, error: error.message });
          return false;
        }
      })
    );
    if (!done.length) throw new ToolError(errors.map((e) => e.error).join('\n'));
    record(call, done, 'edit');
    return { data: { action, nodeIds: done, ...(errors.length ? { errors } : {}) } };
  },
});
