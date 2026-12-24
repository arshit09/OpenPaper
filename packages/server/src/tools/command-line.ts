import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MCP_PATH } from '@openpaper/core';
import { decodeText, writeFileAtomic } from '../fs-utils.ts';
import { CLIENT_INFO_META_KEY } from '../mcp/http.ts';
import { DEFAULT_PORT, type OpenPaperPaths } from '../paths.ts';
import { ensureServer, findRunningServer } from '../server-info.ts';
import { VERSION } from '../version.ts';
import { mcpToolList, TOOLS } from './definitions.ts';
import { listedTool, type Tool } from './tool.ts';

/**
 * Every MCP tool as an `openpaper` command: `openpaper get-screenshot --file-id … --node-id …`. Flags come from the
 * tool's input schema, and the call goes to the running server's MCP endpoint, so a command does exactly what the
 * tool does for an agent. All commands share one MCP session (its id is kept in the data folder): the editor shows
 * them as one agent, "OpenPaper CLI", and `openpaper undo` takes back the last command's change.
 */

/** Who the CLI is to the server. */
export const CLI_CLIENT = { name: 'openpaper-cli', title: 'OpenPaper CLI', version: VERSION };

/** Options every tool command takes; no tool parameter may share their names. */
export const GENERAL_OPTIONS = ['help', 'h', 'input', 'out', 'raw', 'port'] as const;

/** `openpaper tools`, by group. Any tool missing here still lists, under "Other". */
export const TOOL_GROUPS: ReadonlyArray<{ title: string; tools: readonly string[] }> = [
  {
    title: 'Files & folders',
    tools: ['open_file', 'list_resources', 'create_file', 'create_folder', 'rename_resource', 'move_resources', 'archive_resources', 'unarchive_resources'],
  },
  { title: 'Pages', tools: ['create_page', 'update_pages', 'arrange_pages', 'duplicate_page', 'delete_pages'] },
  {
    title: 'Reading',
    tools: [
      'get_basic_info',
      'get_selection',
      'get_node_info',
      'get_children',
      'get_tree_summary',
      'get_screenshot',
      'get_jsx',
      'get_computed_styles',
      'get_fill_image',
      'find_nodes',
      'get_font_family_info',
      'get_guide',
    ],
  },
  {
    title: 'Writing',
    tools: [
      'write_html',
      'create_artboard',
      'update_styles',
      'set_text_content',
      'rename_nodes',
      'duplicate_nodes',
      'move_nodes',
      'delete_nodes',
      'group_nodes',
      'ungroup_nodes',
      'create_section',
      'create_component',
      'create_instances',
      'update_instances',
      'combine_shapes',
      'set_vector_paths',
      'set_node_properties',
      'finish_working_on_nodes',
      'undo',
      'redo',
    ],
  },
  { title: 'Tokens', tools: ['get_tokens', 'create_tokens', 'set_tokens'] },
  { title: 'Design systems', tools: ['get_design_system', 'set_design_system', 'apply_design_tokens'] },
  { title: 'Shaders & animation', tools: ['update_shader', 'get_keyframes', 'set_keyframes'] },
  {
    title: 'Comments',
    tools: [
      'list_comment_threads',
      'get_comment_thread',
      'list_comment_thread_authors',
      'set_comment_thread_status',
      'create_comment_thread',
      'reply_to_comment_thread',
    ],
  },
  { title: 'Export', tools: ['export', 'export_combined_pdf'] },
  {
    title: 'Versions (Git)',
    tools: [
      'get_version_history',
      'start_version_control',
      'save_version',
      'sync_versions',
      'switch_branch',
      'restore_version',
      'stop_version_control',
      'open_design_folder',
    ],
  },
  { title: 'Live sites', tools: ['list_live_sites', 'add_live_site', 'update_live_site', 'remove_live_site'] },
];

/** One-line summaries for tools whose description doesn't open with one (the list shows the first sentence). */
export const SUMMARIES: Readonly<Record<string, string>> = {
  write_html: 'Turn HTML into design layers, inside a node or in its place.',
  finish_working_on_nodes: 'Say you are done with nodes, so the editor stops showing you at work on them.',
  create_section: 'Add a named area of the canvas that keeps artboards together.',
  create_component: 'Make a component: a design kept in one place, with instances that follow it.',
  create_instances: 'Place instances of a component.',
  update_instances: 'Reset, detach or swap instances of components.',
  combine_shapes: 'Join, cut or flatten shapes into one SVG layer.',
  set_vector_paths: 'Change the outlines of the shapes in an SVG layer.',
  set_node_properties: 'Hide, show, lock, unlock or scale layers; set layout guides, vector colors and playback.',
  sync_versions: "Push this branch's commits to the remote, or pull its new ones.",
  open_design_folder: 'Open a design kept as a folder on this computer (one with an openpaper.json).',
  get_guide: 'Read a detailed guide: how to use these tools, shaders, animation, generated images and more.',
};

/** A command-line error: the message is shown as is, with no stack. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Spelling-insensitive key: get_screenshot, get-screenshot and getScreenshot all match. */
export const normalize = (s: string) => s.toLowerCase().replace(/[-_]/g, '');
const kebab = (s: string) => s.replace(/_/g, '-').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** How the command line spells a tool: get_screenshot → get-screenshot. */
export const commandName = (toolName: string) => kebab(toolName);

const BY_COMMAND = new Map(TOOLS.map((t) => [normalize(t.name), t]));

export function findTool(name: string): Tool | undefined {
  return BY_COMMAND.get(normalize(name));
}

// ---------------------------------------------------------------------------------------------------------------
// Parameters

type Schema = { type?: string; description?: string; enum?: unknown[]; anyOf?: Schema[]; items?: Schema; default?: unknown };
type Scalar = 'string' | 'number' | 'integer' | 'boolean';

export interface Param {
  /** The MCP argument name (camelCase). */
  name: string;
  /** Its flag, without the dashes: node-id. */
  flag: string;
  /** boolean: a switch; list: repeatable (or a JSON array); json: an object or anything else nested. */
  kind: Scalar | 'list' | 'json';
  /** What a list holds. */
  item?: Exclude<Scalar, 'boolean'> | 'json';
  required: boolean;
  description: string;
  choices?: string[];
  /** A json value (or list item) may also be plain text, such as export's "nodes-with-exports-only". */
  takesText: boolean;
  default?: unknown;
}

function scalarOf(s: Schema | undefined): Scalar | undefined {
  const t = s?.type;
  return t === 'string' || t === 'number' || t === 'integer' || t === 'boolean' ? t : undefined;
}

const takesText = (s: Schema | undefined) => !!s && (s.type === 'string' || !!s.anyOf?.some((a) => a.type === 'string'));

const paramCache = new WeakMap<Tool, Param[]>();

/** A tool's parameters, read from the same JSON schema MCP clients get (fileId included). */
export function paramsOf(tool: Tool): Param[] {
  const cached = paramCache.get(tool);
  if (cached) return cached;
  const schema = listedTool(tool).inputSchema as { properties?: Record<string, Schema>; required?: string[] };
  const required = new Set(schema.required ?? []);
  const params = Object.entries(schema.properties ?? {}).map(([name, s]): Param => {
    const scalar = scalarOf(s);
    const list = !scalar && s.type === 'array';
    const itemScalar = list ? scalarOf(s.items) : undefined;
    const choices = (list ? s.items?.enum : s.enum)?.map(String);
    return {
      name,
      flag: kebab(name),
      kind: scalar ?? (list ? 'list' : 'json'),
      ...(list ? { item: itemScalar && itemScalar !== 'boolean' ? itemScalar : 'json' } : {}),
      required: required.has(name),
      description: (s.description ?? '').trim(),
      ...(choices ? { choices } : {}),
      takesText: takesText(list ? s.items : s),
      ...(s.default !== undefined ? { default: s.default } : {}),
    };
  });
  paramCache.set(tool, params);
  return params;
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing a command line

export interface ToolCommandLine {
  /** The arguments for the MCP call. */
  args: Record<string, unknown>;
  help: boolean;
  raw: boolean;
  out?: string;
  port?: number;
}

/** Reads a file, or standard input for "-". */
export type SourceReader = (path: string) => Promise<string>;

export const readSource: SourceReader = async (path) => {
  if (path !== '-') return decodeText(await readFile(path));
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return decodeText(Buffer.concat(chunks));
};

function parseBoolean(value: string, flag: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new UsageError(`--${flag} is a switch: use --${flag} or --no-${flag} (or --${flag}=true|false), not "${value}".`);
}

function coerce(p: Param, kind: Exclude<Scalar, 'boolean'> | 'json', raw: string, flag: string): unknown {
  if (kind === 'string') return raw;
  if (kind === 'number' || kind === 'integer') {
    const n = raw.trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n) || (kind === 'integer' && !Number.isInteger(n))) {
      throw new UsageError(`--${flag} needs ${kind === 'integer' ? 'a whole number' : 'a number'}, not "${raw}".`);
    }
    return n;
  }
  const text = raw.trim();
  // Text that isn't an object or array is taken as text where the parameter allows it.
  if (p.takesText && !/^[[{]/.test(text)) return raw;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(
      `--${flag} needs JSON${p.takesText ? ' or text' : ''}: ${error instanceof Error ? error.message : String(error)}. ` +
        `Shells can mangle quotes; --${p.flag}-file <path> reads the value from a file instead.`
    );
  }
}

/** Turn a tool command's arguments (everything after the tool's name) into MCP arguments. */
export async function parseToolCommandLine(tool: Tool, argv: string[], read: SourceReader = readSource): Promise<ToolCommandLine> {
  const command = commandName(tool.name);
  const seeHelp = `See: openpaper ${command} --help`;
  const params = paramsOf(tool);
  const byKey = new Map(params.map((p) => [normalize(p.name), p]));
  const result: ToolCommandLine = { args: {}, help: false, raw: false };
  const given: Record<string, unknown> = {};
  let input: Record<string, unknown> = {};
  let stdinUsed = false;

  const load = async (path: string) => {
    if (path === '-') {
      if (stdinUsed) throw new UsageError('Only one option can read standard input (-).');
      stdinUsed = true;
    }
    try {
      return await read(path);
    } catch (error) {
      throw new UsageError(`Couldn't read ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const setOnce = (p: Param, value: unknown) => {
    if (p.name in given) throw new UsageError(`--${p.flag} was given twice. ${seeHelp}`);
    given[p.name] = value;
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '-h' || token === '--help') {
      result.help = true;
      continue;
    }
    if (!token.startsWith('--') || token === '--') {
      throw new UsageError(`Unexpected argument "${token}": give parameters as --name value. ${seeHelp}`);
    }
    const eq = token.indexOf('=');
    const flag = eq < 0 ? token.slice(2) : token.slice(2, eq);
    const inline = eq < 0 ? undefined : token.slice(eq + 1);
    const value = (): string => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new UsageError(`--${flag} needs a value. ${seeHelp}`);
      return argv[++i]!;
    };
    const key = normalize(flag);

    if (key === 'raw') {
      result.raw = inline === undefined || parseBoolean(inline, flag);
      continue;
    }
    if (key === 'out') {
      result.out = value();
      continue;
    }
    if (key === 'port') {
      const v = value();
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 65_535) throw new UsageError(`--port needs a port number, not "${v}".`);
      result.port = n;
      continue;
    }
    if (key === 'input') {
      const v = value();
      const text = /^\s*[[{]/.test(v) ? v : await load(v);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw new UsageError(`--input needs a JSON object (or a file or - holding one): ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UsageError('--input needs a JSON object of parameters.');
      for (const name of Object.keys(parsed)) {
        if (!params.some((p) => p.name === name)) throw new UsageError(`--input has "${name}", which ${command} doesn't take. ${seeHelp}`);
      }
      input = { ...input, ...(parsed as Record<string, unknown>) };
      continue;
    }

    let param = byKey.get(key);
    let negated = false;
    let fromFile = false;
    if (!param && flag.startsWith('no-')) {
      const p = byKey.get(normalize(flag.slice(3)));
      if (p?.kind === 'boolean') [param, negated] = [p, true];
    }
    if (!param && key.endsWith('file')) {
      const p = byKey.get(key.slice(0, -'file'.length));
      if (p) [param, fromFile] = [p, true];
    }
    if (!param) throw new UsageError(`${command} has no --${flag} option. ${seeHelp}`);

    if (param.kind === 'boolean') {
      if (negated) {
        if (inline !== undefined) throw new UsageError(`--${flag} doesn't take a value.`);
        setOnce(param, false);
      } else if (fromFile) setOnce(param, parseBoolean(await load(value()), flag));
      else if (inline !== undefined) setOnce(param, parseBoolean(inline, flag));
      else if (argv[i + 1] === 'true' || argv[i + 1] === 'false') setOnce(param, argv[++i] === 'true');
      else setOnce(param, true);
      continue;
    }

    let raw = fromFile ? await load(value()) : value();
    if (param.kind === 'list') {
      const text = raw.trim();
      let items: unknown[] | undefined;
      if (text.startsWith('[')) {
        try {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) items = parsed;
        } catch {
          // Not a JSON array: one item that happens to start with "[" (or a mistake the server will name).
        }
      }
      if (!items && fromFile && param.item !== 'json') {
        // A file of plain items: one per line.
        items = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => coerce(param, param.item as Exclude<Scalar, 'boolean'>, line, flag));
      }
      items ??= [coerce(param, param.item!, raw, flag)];
      given[param.name] = [...((given[param.name] as unknown[] | undefined) ?? []), ...items];
      continue;
    }
    // Editors end files with a newline that isn't part of the value.
    if (fromFile && param.kind === 'string') raw = raw.replace(/(\r?\n)+$/, '');
    setOnce(param, coerce(param, param.kind, raw, flag));
  }

  result.args = { ...input, ...given };
  if (!result.help) {
    const missing = params.filter((p) => p.required && result.args[p.name] === undefined);
    if (missing.length) {
      const names = missing.map((p) => `--${p.flag}`);
      const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
      const fileHint = missing.some((p) => p.name === 'fileId') ? ' `openpaper list-resources` lists the files; the one you have open is marked active.' : '';
      throw new UsageError(`${command} needs ${list}.${fileHint} ${seeHelp}`);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Help

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
}

/** Wrap `body` beside a left column, like a man page's option list. */
function columns(rows: Array<[string, string]>, width: number, indent = 2, max = 32): string[] {
  const col = Math.min(Math.max(0, ...rows.map(([left]) => indent + left.length + 2)), max);
  const out: string[] = [];
  for (const [left, body] of rows) {
    const text = wrap(body, Math.max(width - col, 30));
    const head = ' '.repeat(indent) + left;
    if (head.length + 2 > col) {
      out.push(head);
      for (const t of text) if (t) out.push(' '.repeat(col) + t);
    } else {
      out.push(head.padEnd(col) + (text[0] ?? ''));
      for (const t of text.slice(1)) out.push(' '.repeat(col) + t);
    }
  }
  return out;
}

function valueHint(p: Param): string {
  const scalar = (kind: Param['item'] | Param['kind'], name: string) => {
    if (p.choices) {
      const all = p.choices.join('|');
      return all.length <= 30 ? `<${all}>` : '<choice>';
    }
    if (kind === 'string') return /Ids?$/.test(name) ? '<id>' : '<text>';
    if (kind === 'number' || kind === 'integer') return `<${kind}>`;
    return '<json>';
  };
  if (p.kind === 'boolean') return '';
  if (p.kind === 'list') return `${scalar(p.item, p.name)}...`;
  return scalar(p.kind, p.name);
}

/** The width help text wraps to. */
export function helpWidth(): number {
  const columns = process.stdout.isTTY ? process.stdout.columns : 0;
  return Math.max(60, Math.min(columns || 100, 100));
}

/** `openpaper <tool> --help`. */
export function toolHelp(tool: Tool, width = helpWidth()): string {
  const command = commandName(tool.name);
  const params = paramsOf(tool);
  const required = params.filter((p) => p.required);
  const flagOf = (p: Param) => `--${p.flag}${valueHint(p) ? ` ${valueHint(p)}` : ''}`;
  const usage = [`openpaper ${command}`, ...required.map(flagOf), ...(params.length > required.length ? ['[options]'] : [])].join(' ');
  const lines = [`openpaper ${command}`, '', ...wrap(tool.description, width), '', `Usage: ${usage}`, ''];

  if (params.length) {
    lines.push('Parameters:');
    lines.push(
      ...columns(
        params.map((p) => {
          const notes = [p.required ? 'Required.' : '', p.description];
          if (p.choices && valueHint(p).startsWith('<choice>')) notes.push(`One of: ${p.choices.join(', ')}.`);
          if (p.default !== undefined) notes.push(`Default: ${JSON.stringify(p.default)}.`);
          return [flagOf(p), notes.filter(Boolean).join(' ')];
        }),
        width
      )
    );
    lines.push('');
    const list = params.find((p) => p.kind === 'list');
    if (list) lines.push(...wrap(`Lists take the flag once per item (--${list.flag} a --${list.flag} b) or one JSON array.`, width));
    const toggle = params.find((p) => p.kind === 'boolean');
    if (toggle) lines.push(...wrap(`Switches: --${toggle.flag} turns one on, --no-${toggle.flag} off.`, width));
    const bulky = params.find((p) => p.kind === 'json' || p.item === 'json' || /^(html|css)$/.test(p.name));
    const example = bulky ?? params.find((p) => p.kind === 'string' && !/Ids?$/.test(p.name)) ?? params[0]!;
    lines.push(
      ...wrap(
        `Any parameter can come from a file: --${example.flag}-file <path>, or - for standard input.` +
          (bulky ? ' Use it for HTML and JSON, which shells mangle.' : ''),
        width
      ),
      ''
    );
  }

  lines.push('Options:');
  lines.push(
    ...columns(
      [
        ['--input <json|path|->', 'Every parameter as one JSON object, the way an MCP client sends them. Flags add to it.'],
        ['--out <path>', 'Where to save images the tool returns: a file or a folder (default: the current folder).'],
        ['--raw', "Print the tool's whole MCP result as JSON."],
        ['--port <n>', `The OpenPaper server's port (default ${DEFAULT_PORT}). It starts in the background when it isn't running.`],
      ],
      width
    )
  );
  return lines.join('\n');
}

function summaryOf(tool: Tool): string {
  if (SUMMARIES[tool.name]) return SUMMARIES[tool.name]!;
  const text = tool.description.replace(/^OpenPaper extension\.\s*/, '').replace(/\s+/g, ' ').trim();
  return /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
}

/** `openpaper tools`. */
export function toolList(width = helpWidth()): string {
  const grouped = new Set(TOOL_GROUPS.flatMap((g) => g.tools));
  const groups = [...TOOL_GROUPS, { title: 'Other', tools: TOOLS.map((t) => t.name).filter((n) => !grouped.has(n)) }];
  const col = 2 + Math.max(...TOOLS.map((t) => commandName(t.name).length)) + 2;
  const lines = [
    ...wrap(
      "OpenPaper's design tools: everything an agent can do over MCP, as commands. Run one with " +
        '`openpaper <tool> --parameter value`; `openpaper <tool> --help` lists its parameters. ' +
        'Tool names work with dashes or underscores (get-screenshot, get_screenshot).',
      width
    ),
    '',
    ...wrap('New here? Read the guide first: openpaper get-guide --topic paper-mcp-instructions', width),
  ];
  for (const group of groups) {
    const tools = group.tools.map((n) => TOOLS.find((t) => t.name === n)).filter((t): t is Tool => !!t);
    if (!tools.length) continue;
    lines.push('', group.title);
    for (const tool of tools) {
      let summary = summaryOf(tool);
      const room = width - col;
      if (summary.length > room) summary = `${summary.slice(0, room - 1).trimEnd()}…`;
      lines.push(`  ${commandName(tool.name)}`.padEnd(col) + summary);
    }
  }
  return lines.join('\n');
}

/** For a name that is neither a command nor a tool. */
export function unknownCommandMessage(name: string): string {
  const key = normalize(name);
  const close = key
    ? TOOLS.filter((t) => normalize(t.name).includes(key))
        .map((t) => commandName(t.name))
        .slice(0, 6)
    : [];
  return (
    `Unknown command "${name}".` +
    (close.length ? ` Did you mean ${close.join(', ')}?` : '') +
    '\n`openpaper --help` lists the commands, `openpaper tools` the design tools.'
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Whole command lines (from an agent)

/**
 * Split a command line the way a POSIX shell would: words, '…' and "…" quotes, backslash escapes and line
 * continuations, plus one heredoc (`<<'EOF'` … `EOF`), whose body becomes standard input. Anything that would
 * run more than one program or touch files (pipes, redirects, ;, &&, substitutions) is refused.
 *
 * `shell`: the line is about to run in a real shell (Claude Code's Bash), so whatever the shell would expand is
 * refused as well: variables and `$'…'` (outside single quotes), file name patterns, and a heredoc whose delimiter
 * isn't quoted. What is left runs exactly as split here.
 *
 * Self-contained, with no references outside itself: Claude Code's hook runs this function's own source.
 */
export function splitCommandLine(text: string, shell = false): { argv: string[]; stdin?: string } | { error: string } {
  const ONE_COMMAND = "Run one openpaper command at a time: pipes, redirects, ; and && aren't available here.";
  const NO_SUBSTITUTION = "Command substitution ($(…) and backticks) isn't available here.";
  const NO_VARIABLES = "Shell variables aren't available here: put text with a $ in single quotes ('…').";
  const NO_PATTERNS = "File name patterns aren't available here: put text with *, ? or [ in quotes.";
  const argv: string[] = [];
  let word: string | null = null;
  let heredoc: { delimiter: string; stripTabs: boolean } | null = null;
  let i = 0;
  const end = () => {
    if (word !== null) argv.push(word);
    word = null;
  };
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') {
      if (text[i + 1] === '\n') i++;
      else if (text[i + 1] === '\r' && text[i + 2] === '\n') i += 2;
      else word = (word ?? '') + (text[++i] ?? '\\');
      continue;
    }
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) return { error: "A ' quote isn't closed." };
      word = (word ?? '') + text.slice(i + 1, close);
      i = close;
      continue;
    }
    if (c === '"') {
      let s = '';
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        const d = text[j]!;
        if (d === '\\' && '"\\$`\n'.includes(text[j + 1] ?? '\0')) {
          if (text[j + 1] !== '\n') s += text[j + 1];
          j++;
        } else if (d === '`' || (d === '$' && text[j + 1] === '(')) return { error: NO_SUBSTITUTION };
        else if (shell && d === '$') return { error: NO_VARIABLES };
        else s += d;
      }
      if (j >= text.length) return { error: 'A " quote isn\'t closed.' };
      word = (word ?? '') + s;
      i = j;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      end();
      continue;
    }
    if (c === '\n') {
      end();
      if (heredoc) {
        i++;
        break;
      }
      if (text.slice(i).trim()) return { error: ONE_COMMAND };
      break;
    }
    if (c === '<' && text[i + 1] === '<') {
      end();
      if (heredoc) return { error: 'Only one heredoc fits in a command.' };
      i += 2;
      const stripTabs = text[i] === '-';
      if (stripTabs) i++;
      while (text[i] === ' ' || text[i] === '\t') i++;
      let delimiter: string;
      const q = text[i];
      if (q === "'" || q === '"') {
        const close = text.indexOf(q, i + 1);
        if (close < 0) return { error: `A ${q} quote isn't closed.` };
        delimiter = text.slice(i + 1, close);
        i = close;
      } else {
        delimiter = /^\w+/.exec(text.slice(i))?.[0] ?? '';
        if (!delimiter) return { error: "A heredoc needs a delimiter, such as <<'EOF'." };
        // A shell expands $… and `…` in an unquoted heredoc's text.
        if (shell) return { error: `Quote the heredoc's delimiter (<<'${delimiter}') so the shell leaves its text alone.` };
        i += delimiter.length - 1;
      }
      heredoc = { delimiter, stripTabs };
      continue;
    }
    if (c === '`' || (c === '$' && text[i + 1] === '(')) return { error: NO_SUBSTITUTION };
    if ('|&;<>'.includes(c)) return { error: ONE_COMMAND };
    if (shell && c === '$') return { error: NO_VARIABLES };
    if (shell && '*?['.includes(c)) return { error: NO_PATTERNS };
    word = (word ?? '') + c;
  }
  end();
  if (!heredoc) return { argv };
  const { delimiter, stripTabs } = heredoc;
  const lines = text
    .slice(i)
    .split(/\r?\n/)
    .map((l) => (stripTabs ? l.replace(/^\t+/, '') : l));
  const last = lines.indexOf(delimiter);
  if (last < 0) return { error: `The heredoc never ends: put ${delimiter} on a line of its own.` };
  if (lines.slice(last + 1).some((l) => l.trim())) return { error: ONE_COMMAND };
  return { argv, stdin: `${lines.slice(0, last).join('\n')}\n` };
}

/**
 * The tool call an `openpaper <tool> …` command line makes, read leniently (for a one-line summary in the chat,
 * so nothing is checked and files aren't read). Null when it isn't one. `help`: the line only asks for help, with a
 * tool's (`openpaper write-html --help`) or for the list (`openpaper tools`, where `tool` is '').
 */
export function describeCommandLine(command: string): { tool: string; args: Record<string, unknown>; help?: boolean } | null {
  const split = splitCommandLine(command);
  if ('error' in split) return null;
  const [program, first, ...more] = split.argv;
  if (!program || basename(program).replace(/\.(cmd|exe|js)$/i, '') !== 'openpaper') return null;
  if (!first || first === 'tools' || first === '--help' || first === '-h' || (first === 'help' && !more.length)) return { tool: '', args: {}, help: true };
  const [name, rest] = first === 'help' ? [more[0]!, ['--help']] : [first, more];
  const tool = findTool(name);
  if (!tool) return null;
  if (rest.includes('--help') || rest.includes('-h')) return { tool: tool.name, args: {}, help: true };
  const byKey = new Map(paramsOf(tool).map((p) => [normalize(p.name), p]));
  const args: Record<string, unknown> = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    const key = normalize(eq < 0 ? token.slice(2) : token.slice(2, eq));
    const fromFile = !byKey.has(key) && key.endsWith('file');
    const param = byKey.get(fromFile ? key.slice(0, -'file'.length) : key);
    if (!param) continue;
    if (param.kind === 'boolean') {
      args[param.name] = true;
      continue;
    }
    let value = eq < 0 ? (rest[i + 1]?.startsWith('--') ? undefined : rest[++i]) : token.slice(eq + 1);
    if (fromFile) value = value === '-' ? split.stdin : undefined;
    if (value === undefined) continue;
    let parsed: unknown = value;
    if (param.kind === 'json' || param.kind === 'list') {
      try {
        parsed = JSON.parse(value);
      } catch {
        // Plain text: keep it.
      }
    }
    if (param.kind === 'list') args[param.name] = [...((args[param.name] as unknown[] | undefined) ?? []), ...(Array.isArray(parsed) ? parsed : [parsed])];
    else args[param.name] = parsed;
  }
  return { tool: tool.name, args };
}

// ---------------------------------------------------------------------------------------------------------------
// Running a tool

export interface Output {
  write(text: string): unknown;
}

export interface ToolCommandOptions {
  paths: OpenPaperPaths;
  stdout?: Output;
  stderr?: Output;
  /** Where relative paths start, and where images are saved when --out doesn't say (default: the working directory). */
  cwd?: string;
  read?: SourceReader;
  /** The server's port when --port doesn't say (default: the running server's, from the data folder). */
  port?: number;
  /**
   * Keep files to this folder, for an agent working through the CLI: --*-file and --input read only inside it
   * (or standard input), and images are saved only inside it. It is also the default working directory.
   */
  sandbox?: string;
  /** The MCP session and the name the editor shows (default: the CLI's own session, "OpenPaper CLI"). */
  session?: { id: string; client: { name: string; title?: string; version: string } };
}

/** Whether `path` is `dir` or inside it. */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Options from the environment, for a CLI an agent runs: OPENPAPER_CLI_SANDBOX (the folder files are kept to),
 * OPENPAPER_PORT, and OPENPAPER_CLI_SESSION with OPENPAPER_CLI_CLIENT (the session and the client name the
 * editor shows, such as claude-code).
 */
export function environmentOptions(env: NodeJS.ProcessEnv = process.env): Pick<ToolCommandOptions, 'sandbox' | 'port' | 'session'> {
  const port = Number(env.OPENPAPER_PORT);
  const id = env.OPENPAPER_CLI_SESSION?.trim();
  const name = env.OPENPAPER_CLI_CLIENT?.trim();
  return {
    ...(env.OPENPAPER_CLI_SANDBOX ? { sandbox: resolve(env.OPENPAPER_CLI_SANDBOX) } : {}),
    ...(Number.isInteger(port) && port > 0 && port < 65_536 ? { port } : {}),
    ...(id && /^[\w-]{8,128}$/.test(id) ? { session: { id, client: name ? { name, version: VERSION } : CLI_CLIENT } } : {}),
  };
}

/** The CLI's MCP session, kept across commands so the server sees one agent (with one undo history). */
async function cliSessionId(paths: OpenPaperPaths): Promise<string> {
  const file = join(paths.home, 'cli-session.json');
  try {
    const { id } = JSON.parse(await readFile(file, 'utf8')) as { id?: unknown };
    if (typeof id === 'string' && /^[\w-]{8,128}$/.test(id)) return id;
  } catch {
    // First command, or an unreadable file: start a new session.
  }
  const id = randomUUID();
  await writeFileAtomic(file, `${JSON.stringify({ id })}\n`);
  return id;
}

type Content = CallToolResult['content'][number];

/** The `{file, contentHash}` item file-scoped tools put first. */
function isFileHeader(item: Content | undefined): boolean {
  if (item?.type !== 'text' || !item.text.startsWith('{')) return false;
  try {
    const head = JSON.parse(item.text) as Record<string, unknown>;
    return Object.keys(head).length === 2 && 'file' in head && 'contentHash' in head;
  } catch {
    return false;
  }
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};
const extensionFor = (mimeType: string) => IMAGE_EXTENSIONS[mimeType] ?? (mimeType.split('/')[1]?.replace(/[^a-z0-9].*$/i, '') || 'img');

/** Where each returned image goes: --out (a file or a folder), else <tool>-<node>.<ext> in the working directory. */
async function imagePaths(mimeTypes: string[], out: string | undefined, tool: Tool, args: Record<string, unknown>, cwd: string): Promise<string[]> {
  const node = typeof args.nodeId === 'string' && args.nodeId ? `-${args.nodeId.replace(/[^\w.-]+/g, '_')}` : '';
  const base = `${commandName(tool.name).replace(/^get-/, '')}${node}`;
  const names = mimeTypes.map((m, i) => `${base}${mimeTypes.length > 1 ? `-${i + 1}` : ''}.${extensionFor(m)}`);
  if (!out) return names.map((n) => resolve(cwd, n));
  const target = resolve(cwd, out);
  const isFolder = /[\\/]$/.test(out) || (await stat(target).then((s) => s.isDirectory(), () => false));
  if (isFolder) return names.map((n) => join(target, n));
  if (mimeTypes.length === 1) return [target];
  const ext = extname(target);
  const stem = target.slice(0, target.length - ext.length);
  return mimeTypes.map((m, i) => `${stem}-${i + 1}${ext || `.${extensionFor(m)}`}`);
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * `openpaper <tool> …`: parse, call the tool on the running server (starting it when needed) and print the result.
 * Text goes to stdout (stderr when the tool reports an error), images to files. Resolves with the exit code.
 */
export async function runToolCommand(name: string, argv: string[], opts: ToolCommandOptions): Promise<number> {
  const stdout = opts.stdout ?? process.stdout;
  const stderr = opts.stderr ?? process.stderr;
  const tool = findTool(name);
  if (!tool) {
    stderr.write(`${unknownCommandMessage(name)}\n`);
    return 1;
  }

  const cwd = opts.cwd ?? opts.sandbox ?? process.cwd();
  const read = opts.read ?? readSource;
  const sandbox = opts.sandbox;
  const confinedRead: SourceReader = async (path) => {
    if (path === '-') return read(path);
    const full = resolve(cwd, path);
    if (sandbox && !isInside(sandbox, full)) throw new Error(`only files in ${sandbox} can be read here`);
    return read(full);
  };

  let line: ToolCommandLine;
  try {
    line = await parseToolCommandLine(tool, argv, confinedRead);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    stderr.write(`${error.message}\n`);
    return 1;
  }
  if (line.help) {
    stdout.write(`${toolHelp(tool)}\n`);
    return 0;
  }

  let port: number;
  try {
    const wanted = line.port ?? opts.port;
    if (!(await findRunningServer(opts.paths, wanted))) stderr.write('Starting OpenPaper…\n');
    port = await ensureServer(opts.paths, { port: wanted });
  } catch (error) {
    stderr.write(`${message(error)}\n`);
    return 1;
  }

  const session = opts.session ?? { id: await cliSessionId(opts.paths), client: CLI_CLIENT };
  const client = new Client(session.client);
  let result: CallToolResult;
  try {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${MCP_PATH}`), { sessionId: session.id });
    // With a session id the client skips `initialize`; the server resumes the session, and learns who is
    // calling from the client info on each call (as it does for the stdio relay).
    await client.connect(transport);
    result = (await client.callTool(
      { name: tool.name, arguments: line.args, _meta: { [CLIENT_INFO_META_KEY]: session.client } },
      undefined,
      // The server times the tool out itself; this only covers a server that stops answering.
      { timeout: (tool.timeoutMs ?? 60_000) + 30_000 }
    )) as CallToolResult;
  } catch (error) {
    stderr.write(`${commandName(tool.name)} failed: ${message(error)}\n`);
    return 1;
  } finally {
    await client.close().catch(() => {});
  }

  const exitCode = result.isError ? 1 : 0;
  if (line.raw) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return exitCode;
  }
  const content = isFileHeader(result.content[0]) ? result.content.slice(1) : result.content;
  const text = result.isError ? stderr : stdout;
  try {
    const images = content.filter((c): c is Extract<Content, { type: 'image' }> => c.type === 'image');
    const paths = await imagePaths(
      images.map((i) => i.mimeType),
      line.out,
      tool,
      line.args,
      cwd
    );
    if (sandbox && paths.some((path) => !isInside(sandbox, path))) throw new Error(`images can only be saved in ${sandbox} here`);
    for (const item of content) {
      if (item.type === 'text') text.write(item.text.endsWith('\n') ? item.text : `${item.text}\n`);
      else if (item.type === 'image') {
        const path = paths[images.indexOf(item)]!;
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, Buffer.from(item.data, 'base64'));
        stdout.write(`Saved image to ${path}\n`);
      } else text.write(`${JSON.stringify(item)}\n`);
    }
  } catch (error) {
    stderr.write(`Couldn't save the result: ${message(error)}\n`);
    return 1;
  }
  return exitCode;
}

/** `openpaper tools`: the grouped list, or with --raw every tool's MCP definition. */
export function toolsCommand(argv: string[], stdout: Output = process.stdout): number {
  if (argv.includes('--raw')) stdout.write(`${JSON.stringify(mcpToolList(), null, 2)}\n`);
  else stdout.write(`${toolList()}\n`);
  return 0;
}
