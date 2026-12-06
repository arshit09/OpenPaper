import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OpError, parseFileReference, tokensContentHash } from '@openpaper/core';
import type { LiveDocument } from '../hub.ts';
import type { McpRuntime, McpSession } from '../mcp/http.ts';
import { harnessLabel } from '../presence.ts';
import { VERSION } from '../version.ts';
import type { ToolEnv } from './context.ts';
import { mcpToolList, summarize, TOOLS_BY_NAME } from './definitions.ts';
import { SERVER_INSTRUCTIONS } from './guides.ts';
import { inputSchemaFor, ToolError, type Call, type HandlerResult, type ToolScope } from './tool.ts';

const TOOL_TIMEOUT_MS = 60_000;

function text(message: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: message }], ...(isError ? { isError: true } : {}) };
}

function header(live: LiveDocument) {
  return {
    type: 'text' as const,
    text: JSON.stringify({ file: { id: live.id, name: live.doc.name }, contentHash: { tokens: tokensContentHash(live.doc.tokens) } }, null, 2),
  };
}

function toToolResult(result: HandlerResult, scope: ToolScope, live: LiveDocument | null): CallToolResult {
  const prefix = scope !== 'app' && live ? [header(live)] : [];
  if ('content' in result) return { content: [...prefix, ...result.content], ...(result.isError ? { isError: true } : {}) };
  if ('error' in result) return { content: [...prefix, { type: 'text', text: result.error }], isError: true };
  const body = typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2);
  return { content: [...prefix, { type: 'text', text: body }] };
}

export class ToolRuntime implements McpRuntime {
  readonly serverName = 'openpaper';
  readonly serverVersion = VERSION;

  constructor(private readonly env: ToolEnv) {}

  instructions(): string {
    return SERVER_INSTRUCTIONS;
  }

  listTools() {
    return mcpToolList() as ReturnType<McpRuntime['listTools']>;
  }

  onSessionEnded(session: McpSession): void {
    this.env.presence.removeAgent(session.id);
  }

  async callTool(session: McpSession, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const tool = TOOLS_BY_NAME.get(name);
    if (!tool) return text(`Unknown tool: ${name}`, true);
    const parsed = inputSchemaFor(tool).safeParse(args);
    if (!parsed.success) {
      return text(
        `Invalid arguments for tool ${name}: ${parsed.error.message}\n\nTry once more, and if it still fails, ask the user to restart their MCP connection to get the latest tool definitions.`,
        true
      );
    }
    const validated = parsed.data as Record<string, any>;
    const actor = { kind: 'agent' as const, id: session.id, name: harnessLabel(session.clientInfo) };

    let live: LiveDocument | null = null;
    if (tool.scope !== 'app') {
      let fileId: string | null = null;
      if (validated.fileId !== undefined) {
        const ref = parseFileReference(validated.fileId);
        if (!ref) return text(`Invalid fileId "${String(validated.fileId)}". Expected an OpenPaper file id, /file/<id> route, or file URL.`, true);
        fileId = ref.fileId;
      } else {
        fileId = this.env.views.activeFileId();
      }
      if (!fileId) return text('Open a file in OpenPaper to use this tool, or pass fileId (call list_resources to find files).', true);
      if (!this.env.store.has(fileId)) return text(`File not found: "${fileId}". Use list_resources to find files.`, true);
      live = await this.env.hub.get(fileId);
    }

    const call: Call = { env: this.env, session, actor, tool, args: validated, live };
    const started = Date.now();
    let result: HandlerResult;
    let timer: NodeJS.Timeout | undefined;
    try {
      result = await Promise.race([
        tool.run(call),
        new Promise<HandlerResult>((resolve) => {
          timer = setTimeout(() => resolve({ error: 'Tool call timed out. Please check your file then try again.' }), tool.timeoutMs ?? TOOL_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      // An edit that can't be made (OpError) is the agent's to fix, like a bad tool call.
      if (error instanceof ToolError || error instanceof OpError) result = { error: error.message };
      else {
        console.error(`[openpaper] tool ${name} failed`, error);
        result = { error: error instanceof Error ? error.message : String(error) };
      }
    } finally {
      clearTimeout(timer);
    }
    const out = toToolResult(result, tool.scope, live);
    // An app tool that names a file (open_file) is logged against it.
    const fileForLog = live?.id ?? parseFileReference(validated.fileId)?.fileId;
    if (fileForLog) {
      this.env.presence.log(fileForLog, {
        at: started,
        actor,
        tool: name,
        summary: summarize(name, validated),
        isError: !!out.isError,
        durationMs: Date.now() - started,
      });
    }
    return out;
  }
}
