import { chmod, mkdir, readFile } from 'node:fs/promises';
import { delimiter, extname, join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CLI_COMMANDS } from '../cli-commands.ts';
import { writeFileAtomic } from '../fs-utils.ts';
import type { OpenPaperPaths } from '../paths.ts';
import { readSource, runToolCommand, splitCommandLine, toolList, type ToolCommandOptions } from '../tools/command-line.ts';

/**
 * The built-in agent working through the command line: it runs the design tools as `openpaper` commands
 * instead of calling them as MCP tools. Whatever runs it, the commands it can run are held to the design tools,
 * and the files they read and write to the chat's own folder (OPENPAPER_CLI_SANDBOX).
 *
 * - Claude Code gets its Bash tool, held by a hook to one `openpaper` command at a time, with an `openpaper` on its
 *   PATH that runs this server's CLI, plus Read (kept to the chat's folder by the same hook) to look at its screenshots.
 * - The API runner gets one tool, `openpaper`, whose command line OpenPaper splits and runs itself.
 */

export interface CliModeHost {
  paths: OpenPaperPaths;
  /** This server's port: the agent's commands go to it. */
  port: number;
  /** How to run the `openpaper` CLI: node and its arguments, up to and including the script. */
  launch: string[];
  /** Holds the command, the hook and a folder per chat. */
  dir: string;
}

export type CliSession = NonNullable<ToolCommandOptions['session']>;

/** A chat's own folder: where its commands run, where screenshots land, and the only files they may touch. */
export async function chatFolder(host: CliModeHost, chatKey: string): Promise<string> {
  const folder = join(host.dir, 'chats', chatKey.replace(/[^\w.-]+/g, '_'));
  await mkdir(folder, { recursive: true });
  return folder;
}

const forShell = (s: string) => (process.platform === 'win32' ? s.replace(/\\/g, '/') : s);
const shQuote = (s: string) => `'${forShell(s).replace(/'/g, `'\\''`)}'`;
const cmdQuote = (s: string) => `"${s.replace(/"/g, '""').replace(/%/g, '%%')}"`;

/** Write the `openpaper` command (a shell script, and a .cmd for Windows shells) and return its folder. */
async function writeCommand(host: CliModeHost): Promise<string> {
  const bin = join(host.dir, 'bin');
  const sh = join(bin, 'openpaper');
  await writeFileAtomic(sh, `#!/bin/sh\nexec ${host.launch.map(shQuote).join(' ')} "$@"\n`);
  await chmod(sh, 0o755);
  if (process.platform === 'win32') await writeFileAtomic(join(bin, 'openpaper.cmd'), `@${host.launch.map(cmdQuote).join(' ')} %*\r\n`);
  return bin;
}

/** OpenPaper's environment with the command first on PATH and the CLI held to the chat's folder and session. */
export async function cliEnvironment(host: CliModeHost, folder: string, session: CliSession): Promise<NodeJS.ProcessEnv> {
  const bin = await writeCommand(host);
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Windows spells it Path, and a second PATH key would leave the child with either one.
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = [bin, env[pathKey]].filter(Boolean).join(delimiter);
  return {
    ...env,
    OPENPAPER_HOME: host.paths.home,
    OPENPAPER_PORT: String(host.port),
    OPENPAPER_CLI_SANDBOX: folder,
    OPENPAPER_CLI_SESSION: session.id,
    OPENPAPER_CLI_CLIENT: session.client.name,
  };
}

const ONLY_OPENPAPER = 'Only openpaper commands run here, such as `openpaper get-basic-info --file-id <id>`.';
const ONLY_DESIGN_TOOLS = 'Only the design tools run here: `openpaper tools` lists them.';
/** OpenPaper's own commands, which the agent may not run: all but the help. */
const BUILT_INS = [...CLI_COMMANDS].filter((c) => c !== 'help' && c !== 'tools');

/**
 * Claude Code's PreToolUse hook, for its two tools. Bash runs one `openpaper` design-tool command, split as
 * {@link splitCommandLine} splits it, and nothing else: on its own, Claude Code would also let read-only commands
 * (cat, ls, grep, …) through, anywhere on the disk. Read opens files in the chat's folder only, where the screenshots
 * are. Whatever the hook can't make sense of is refused.
 */
function toolHook(): string {
  return `'use strict';
const path = require('node:path');
// esbuild's helper for keeping function names, in case the function below was built with it.
const __name = (f) => f;
const split = (${splitCommandLine.toString()});
const deny = (reason) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => {
  try {
    const request = JSON.parse(input);
    const tool = request.tool_input || {};
    if (request.tool_name === 'Bash') {
      const line = split(String(tool.command || ''), true);
      if (line.error) return deny(line.error);
      if (line.argv[0] !== 'openpaper') return deny(${JSON.stringify(ONLY_OPENPAPER)});
      if (${JSON.stringify(BUILT_INS)}.includes(line.argv[1])) return deny(${JSON.stringify(ONLY_DESIGN_TOOLS)});
      return;
    }
    const root = process.env.OPENPAPER_CLI_SANDBOX;
    const file = String(tool.file_path || '');
    const rel = root && file ? path.relative(root, path.resolve(root, file)) : '..';
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return;
    deny('Only files in your working folder (the screenshots your commands save) can be read here.');
  } catch {
    deny('OpenPaper could not check this, so it was refused.');
  }
});
`;
}

/** Settings for Claude Code's CLI runs (the hook), written once per run; returns the file. */
export async function claudeCodeSettings(host: CliModeHost): Promise<string> {
  const hook = join(host.dir, 'tool-hook.cjs');
  const settings = join(host.dir, 'claude-settings.json');
  await writeFileAtomic(hook, toolHook());
  const command = `"${forShell(host.launch[0]!)}" "${forShell(hook)}"`;
  await writeFileAtomic(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|Read', hooks: [{ type: 'command', command, timeout: 10 }] }] } }, null, 2));
  return settings;
}

/** System prompt notes for an agent working through the command line. */
export function commandLineNotes(runner: 'claude-code' | 'api'): string {
  const how = runner === 'api' ? 'with your openpaper tool (the whole command line goes in `command`)' : 'with your Bash tool';
  const look =
    runner === 'api'
      ? 'get-screenshot saves a JPEG in your working folder, and the image comes back with its output.'
      : 'get-screenshot saves a JPEG in your working folder and prints its path: open that file with Read to look at it.';
  return `## Working through the command line

The design tools aren't tool calls here: you run each one as an \`openpaper\` command ${how}. Everything above that names a tool applies to its command.

- A tool is the command of the same name with dashes, and its parameters are flags: get_basic_info({ fileId: "F" }) is \`openpaper get-basic-info --file-id F\`, and get_guide({ topic: "shaders" }) is \`openpaper get-guide --topic shaders\`.
- Lists repeat the flag (\`--node-ids A --node-ids B\`) or take one JSON array. Objects take JSON in single quotes (\`--styles '{"width":"390px","height":"844px"}'\`). Switches are \`--push\` and \`--no-push\`.
- \`openpaper <tool> --help\` shows a tool's flags and \`openpaper tools\` lists every command. Check a tool's help before you first use it.
- Send HTML (and long JSON) on standard input with a quoted heredoc, so the shell leaves it alone:
  openpaper write-html --file-id F --target-node-id N --mode insert-children --html-file - <<'EOF'
  <div layer-name="Card" style="display:flex; padding:24px">…</div>
  EOF
- Output is JSON. A command that fails says why and exits with code 1.
- ${look}
- Only openpaper's design-tool commands run here, one per call: no pipes, redirects, shell variables, other programs, or files outside your working folder.`;
}

/** The API runner's one tool. */
export const CLI_TOOL: Anthropic.Beta.BetaTool = {
  name: 'openpaper',
  description:
    'Run one openpaper command (a design tool, as a command line) and get its output. Example: `openpaper get-basic-info --file-id F`. ' +
    '`openpaper tools` lists the commands and `openpaper <tool> --help` shows one\'s flags. Images a command saves are shown to you.',
  input_schema: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: "The command line, starting with openpaper. Quote values as a shell would; a heredoc (<<'EOF' … EOF) becomes standard input.",
      },
      stdin: { type: 'string', description: 'Standard input, read by --<parameter>-file - (instead of a heredoc).' },
    },
    required: ['command'],
    additionalProperties: false,
  },
};

const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

const failed = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });

/**
 * Run the API runner's `openpaper` tool: split the command line, run the design tool (in this process, over the
 * server's MCP endpoint, as the CLI does) and return its output, with the images it saved.
 */
export async function runCliTool(host: CliModeHost, folder: string, session: CliSession, input: Record<string, unknown>): Promise<CallToolResult> {
  const split = splitCommandLine(typeof input.command === 'string' ? input.command : '');
  if ('error' in split) return failed(split.error);
  const stdin = typeof input.stdin === 'string' ? input.stdin : split.stdin;
  const [program, name, ...rest] = split.argv;
  if (program !== 'openpaper') return failed(ONLY_OPENPAPER);
  if (!name || name === 'tools' || name === '--help' || name === '-h' || (name === 'help' && !rest.length)) {
    return { content: [{ type: 'text', text: toolList(100) }] };
  }
  const [tool, argv] = name === 'help' ? [rest[0]!, ['--help']] : [name, rest];
  if (CLI_COMMANDS.has(tool)) return failed(ONLY_DESIGN_TOOLS);

  let out = '';
  let err = '';
  const code = await runToolCommand(tool, argv, {
    paths: host.paths,
    port: host.port,
    sandbox: folder,
    session,
    stdout: { write: (s: string) => (out += s) },
    stderr: { write: (s: string) => (err += s) },
    read: (path) => (path === '-' ? Promise.resolve(stdin ?? '') : readSource(path)),
  });
  const content: CallToolResult['content'] = [{ type: 'text', text: `${out}${err}`.trim() || (code ? 'Failed.' : '(no output)') }];
  for (const [, path] of out.matchAll(/^Saved image to (.+)$/gm)) {
    const mimeType = IMAGE_TYPES[extname(path!.trim()).toLowerCase()];
    if (!mimeType) continue;
    try {
      content.push({ type: 'image', data: (await readFile(path!.trim())).toString('base64'), mimeType });
    } catch {
      // Gone already: the text still says where it was saved.
    }
  }
  return { content, ...(code ? { isError: true } : {}) };
}
