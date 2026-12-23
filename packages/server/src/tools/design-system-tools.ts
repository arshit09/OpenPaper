import { parseFileReference } from '@openpaper/core';
import { z } from 'zod';
import type { DesignSystemPatch } from '../design-systems.ts';
import { type Call, defineTool, type FileCall, ToolError } from './tool.ts';

/**
 * Design systems: the guidelines and tokens a file, or every file in a folder, should follow. Linking a document
 * on disk is left to the user, in the editor: it would let an agent without file access read files.
 */

const resourceParam = z.string().min(1).describe('Id of the file or folder (list_resources finds them).');

/** The file or folder a call names. File URLs work too, as in other tools. */
function resourceArg(call: Call, id: string): string {
  const known = call.env.store.get(id) ? id : parseFileReference(id)?.fileId;
  if (!known || !call.env.store.get(known)) throw new ToolError(`Resource not found: "${id}". Use list_resources to find files and folders.`);
  return known;
}

/** A design system error (text too long, a link to nothing) as the agent's to fix. */
async function systemCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

async function describe(call: Call, id: string) {
  const entry = call.env.store.get(id)!;
  const { own, sources, tokens, drift } = await systemCall(() => call.env.designSystems.info(id));
  return {
    resource: { id, name: entry.name, type: entry.type },
    sources: sources.map(({ on, ...source }) => ({ setOn: on, ...source })),
    tokens,
    ...(entry.type === 'file' ? { tokensMissingFromFile: drift.missing, tokensDifferentInFile: drift.different } : {}),
    ...(own?.ownOnly ? { followsFolders: false } : {}),
  };
}

/** The note about a file's design system in get_basic_info and open_file. Nothing when it has none. */
export async function designSystemNote(call: FileCall): Promise<Record<string, unknown>> {
  if (!call.env.designSystems.isSet(call.live.id)) return {};
  const { sources, tokens, drift } = await call.env.designSystems.info(call.live.id);
  return {
    designSystem: {
      from: [...new Set(sources.map((s) => (s.on.id === call.live.id ? 'this file' : `folder "${s.on.name}"`)))],
      tokenCount: tokens.length,
      ...(drift.missing.length ? { tokensMissingFromFile: drift.missing.length } : {}),
      ...(drift.different.length ? { tokensDifferentInFile: drift.different.length } : {}),
      next: 'Read it with get_design_system before designing, and follow it.',
    },
  };
}

export const getDesignSystem = defineTool({
  name: 'get_design_system',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description: `OpenPaper extension. The design system a file or folder follows: guidelines and tokens the user wants every design there to keep to. Read it before designing in a file whose get_basic_info mentions one.
- sources lists where it comes from, weakest first: the folders around the file (outermost first), then the file itself. Where they disagree, the later one wins. A source is text the user wrote, a linked document, or a linked OpenPaper file whose tokens (and look: open it with get_screenshot) to follow. The text may hold web links to read, if you can browse.
- tokens is the resulting set. For a file, tokensMissingFromFile and tokensDifferentInFile say how the file's own tokens differ; apply_design_tokens brings them in line.`,
  input: z.object({
    resourceId: resourceParam.optional().describe('Id of the file or folder. Defaults to the file the user is viewing.'),
  }),
  async run(call) {
    const id = call.args.resourceId ?? call.env.views.activeFileId();
    if (!id) throw new ToolError('Open a file in OpenPaper to use this tool, or pass resourceId (call list_resources to find files and folders).');
    return { data: await describe(call, resourceArg(call, id)) };
  },
});

export const setDesignSystem = defineTool({
  name: 'set_design_system',
  scope: 'app',
  annotations: { destructiveHint: true },
  description: `OpenPaper extension. Set the design system of a file, or of a folder so that every file inside follows it. Only when the user asks for it. Pass only what changes; the rest stays as it is.
- text replaces the whole text, so read the current one with get_design_system first when you are adding to it. Write guidelines in Markdown. Tokens in it are picked up from CSS variables (\`--color-primary: #1f6feb;\`) or JSON tokens.
- This doesn't change any file's tokens: call apply_design_tokens after it.
Returns what get_design_system does.`,
  input: z.object({
    resourceId: resourceParam,
    text: z.string().optional().describe('The design system: guidelines, tokens as CSS variables or JSON, links. "" removes the text.'),
    linkedFileId: z.string().optional().describe('An OpenPaper file whose tokens and design system to follow. "" removes the link.'),
    followFolders: z.boolean().optional().describe('Whether it also follows the design systems of the folders around it (it does unless you pass false).'),
  }),
  async run(call) {
    const { text, linkedFileId, followFolders } = call.args;
    const id = resourceArg(call, call.args.resourceId);
    const patch: DesignSystemPatch = {};
    if (text !== undefined) patch.text = text;
    if (linkedFileId !== undefined) patch.link = linkedFileId ? { kind: 'file', fileId: resourceArg(call, linkedFileId) } : null;
    if (followFolders !== undefined) patch.ownOnly = !followFolders;
    if (!Object.keys(patch).length) throw new ToolError('Nothing to change: pass text, linkedFileId or followFolders.');
    await systemCall(() => call.env.designSystems.set(id, patch));
    call.env.resourcesChanged();
    return { data: await describe(call, id) };
  },
});

export const applyDesignTokensTool = defineTool({
  name: 'apply_design_tokens',
  scope: 'app',
  annotations: { destructiveHint: true },
  description:
    "OpenPaper extension. Give a file the tokens of its design system: missing ones are added and ones with another value are updated, so layers that use them follow. Tokens only the file has are kept. For a folder, does this in every file inside it; ask the user first, since that restyles their other designs. Each file's change can be undone with undo. Returns the files that changed.",
  input: z.object({ resourceId: resourceParam }),
  summarize: () => 'Updated design system tokens',
  async run(call) {
    const id = resourceArg(call, call.args.resourceId);
    const changed = await systemCall(() => call.env.designSystems.applyTokens(id, call.actor));
    return { data: { files: changed.map(({ fileId, name, missing, different }) => ({ fileId, name, added: missing, updated: different })), count: changed.length } };
  },
});
