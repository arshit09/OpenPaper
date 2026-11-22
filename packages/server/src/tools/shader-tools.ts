import {
  OpError,
  shaderDef,
  shaderPresets,
  type ShaderProps,
  updateShader as updateShaderIn,
} from '@openpaper/core';
import { record } from './context.ts';
import { z } from 'zod';
import { count, defineTool, ToolError } from './tool.ts';

type ShaderUpdate = { nodeId: string; preset?: string; params?: Record<string, unknown> };

const isRemoteOrData = (u: string) => /^(https?:|data:)/i.test(u);

/** update_shader (OpenPaper extension): apply a preset and/or change params of shader layers. */
export const updateShader = defineTool({
  name: 'update_shader',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'OpenPaper extension. Change the settings of shader layers (GPU effects created with <x-shader> — see get_guide({ topic: "shaders" })). Each update names a shader node and gives a preset to apply and/or params to change; null removes a param (switching an optional group such as grain off). Returns the resulting params. Size, radius, opacity and background are ordinary CSS: use update_styles for those.',
  input: z.object({
    updates: z
      .array(
        z.object({
          nodeId: z.string().describe('Id of the shader layer.'),
          preset: z.string().optional().describe('Preset to apply before params, e.g. "Default" (see the shaders guide for each effect\'s presets).'),
          params: z
            .record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.array(z.string()), z.null()]))
            .optional()
            .describe('Params by name, e.g. { "colors": ["#ff5f6d", "#2b5876"], "speed": 0.4, "grainMixer": null }.'),
        })
      )
      .min(1)
      .describe('One entry per shader layer.'),
  }),
  summarize: (a) => `Adjusted ${count(a.updates)} shader(s)`,
  async run(call) {
    const items = call.args.updates as ShaderUpdate[];
    if (!items.length) throw new ToolError('No updates provided');

    // Remote / data-URI images are imported into the media store first (like write_html images).
    const imageUrls = items.map((u) => u.params?.image).filter((u): u is string => typeof u === 'string' && isRemoteOrData(u));
    const resolved = imageUrls.length ? await call.env.assets.resolveAll(imageUrls) : new Map();

    const updates: Array<{ nodeId: string; type: string; props: ShaderProps }> = [];
    const errors: Array<{ nodeId: string; error: string }> = [];
    call.live.transact(call.actor, 'update_shader', (tx) => {
      for (const item of items) {
        try {
          const params = { ...(item.params ?? {}) };
          if (typeof params.image === 'string' && isRemoteOrData(params.image)) {
            const r = resolved.get(params.image);
            if (!r) throw new OpError(`Could not load the image: ${params.image.slice(0, 120)}`);
            params.image = r.url;
          }
          const props = updateShaderIn(tx, item.nodeId, { preset: item.preset, params });
          updates.push({ nodeId: item.nodeId, type: tx.getNode(item.nodeId)!.component, props });
        } catch (error) {
          if (!(error instanceof OpError)) throw error;
          errors.push({ nodeId: item.nodeId, error: error.message });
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
