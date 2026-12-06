import { z } from 'zod';
import { defineTool, ToolError } from './tool.ts';

/**
 * Undo and redo for an agent's own changes. Each MCP session has its own history in a file, as each editor
 * tab has: stepping back never touches the user's edits or another agent's.
 */

export const undo = defineTool({
  name: 'undo',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    "OpenPaper extension. Undo your most recent change to this file, the way the user's Undo works for theirs. Only changes you made in this session are undone, newest first; the user's edits and other agents' are never touched. Call it again to step further back; redo brings a change back.",
  input: z.object({}),
  summarize: () => 'Undid a change',
  async run(call) {
    const label = call.live.undo(call.actor);
    if (!label) throw new ToolError('Nothing of yours to undo in this file: only changes made in this session can be undone.');
    return { data: { undone: label } };
  },
});

export const redo = defineTool({
  name: 'redo',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: 'OpenPaper extension. Redo the change you last undid in this file with undo. Making a new change after an undo ends what can be redone.',
  input: z.object({}),
  summarize: () => 'Redid a change',
  async run(call) {
    const label = call.live.redo(call.actor);
    if (!label) throw new ToolError('Nothing to redo: undo something first.');
    return { data: { redone: label } };
  },
});
