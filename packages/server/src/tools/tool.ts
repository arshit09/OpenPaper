import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ActorRef, LiveDocument } from '../hub.ts';
import type { McpSession } from '../mcp/http.ts';
import type { ToolEnv } from './context.ts';
import { toInputJsonSchema } from './schema.ts';

/**
 * One MCP tool: its Paper-compatible definition and its handler, side by side. Names, parameters and JSON shapes
 * match Paper's MCP server, so agents (and prompts) written for Paper work with OpenPaper unchanged.
 *
 * - `app` tools work without a file.
 * - `file` tools need `fileId`; `file-optional-id` tools default to the file the user is viewing. Both get the
 *   open file as `call.live`.
 */
export type ToolScope = 'app' | 'file' | 'file-optional-id';

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  consequentialHint?: boolean;
}

/** User-facing failure: becomes an `isError` text result (with the file header). */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export type HandlerResult = { data: unknown } | { error: string } | { content: CallToolResult['content']; isError?: boolean };

export interface Call<A = Record<string, unknown>> {
  env: ToolEnv;
  session: McpSession;
  actor: ActorRef;
  tool: Tool;
  /** Validated arguments. */
  args: A;
  live: LiveDocument | null;
}

/** A call to a file-scoped tool: the file is open. */
export type FileCall<A = Record<string, unknown>> = Call<A> & { live: LiveDocument };

type CallFor<S extends ToolScope, A> = S extends 'app' ? Call<A> & { live: null } : FileCall<A>;

interface ToolSpec<S extends ToolScope, I extends z.ZodType> {
  name: string;
  scope: S;
  description: string;
  annotations: ToolAnnotations;
  /** Declared parameters (fileId is added according to the scope). */
  input: I;
  /**
   * One line for the editor's activity feed. It also runs on a model's raw input before validation (the built-in
   * agent shows tool calls as they stream), so it must cope with any shape.
   */
  summarize?: (args: Record<string, unknown>) => string;
  /** How long a call may take before the agent is told it timed out (default one minute). Git over the network takes longer. */
  timeoutMs?: number;
  run(call: CallFor<S, z.infer<I>>): Promise<HandlerResult>;
}

export interface Tool {
  readonly name: string;
  readonly scope: ToolScope;
  readonly description: string;
  readonly annotations: ToolAnnotations;
  readonly input: z.ZodType;
  summarize?(args: Record<string, unknown>): string;
  readonly timeoutMs?: number;
  run(call: Call): Promise<HandlerResult>;
}

export function defineTool<S extends ToolScope, I extends z.ZodType>(spec: ToolSpec<S, I>): Tool {
  return spec as unknown as Tool;
}

/** Items in a list argument (0 when the model sent something else). */
export const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);

const FILE_ID = {
  file: 'The file to operate on.',
  'file-optional-id': 'The file to operate on. Defaults to the file the user is viewing.',
} as const;

/** The full input schema, including `fileId` for file-scoped tools. */
export function inputSchemaFor(tool: Tool): z.ZodType {
  if (tool.scope === 'app') return tool.input;
  const fileId = tool.scope === 'file' ? z.string().describe(FILE_ID.file) : z.string().optional().describe(FILE_ID['file-optional-id']);
  // Intersecting (not extending) keeps object-level refinements such as find_nodes'.
  return tool.input.and(z.object({ fileId }));
}

/** The tool as MCP `tools/list` describes it. */
export function listedTool(tool: Tool) {
  const base = toInputJsonSchema(tool.input);
  let inputSchema = base;
  if (tool.scope !== 'app') {
    const required = [...((base.required as string[]) ?? []), ...(tool.scope === 'file' ? ['fileId'] : [])];
    inputSchema = {
      ...base,
      properties: { ...((base.properties as Record<string, unknown>) ?? {}), fileId: { type: 'string', description: FILE_ID[tool.scope] } },
      ...(required.length ? { required } : {}),
      additionalProperties: false,
    };
  }
  return { name: tool.name, description: tool.description, inputSchema, annotations: tool.annotations };
}
