import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI_COMMANDS } from '../src/cli-commands.ts';
import { resolvePaths } from '../src/paths.ts';
import { startServer, type RunningServer } from '../src/server.ts';
import { TOOLS, TOOLS_BY_NAME } from '../src/tools/definitions.ts';
import {
  commandName,
  describeCommandLine,
  environmentOptions,
  findTool,
  GENERAL_OPTIONS,
  normalize,
  paramsOf,
  parseToolCommandLine,
  runToolCommand,
  type SourceReader,
  splitCommandLine,
  SUMMARIES,
  TOOL_GROUPS,
  toolHelp,
  toolList,
  UsageError,
} from '../src/tools/command-line.ts';

const tool = (name: string) => TOOLS_BY_NAME.get(name)!;
const noFiles: SourceReader = async (path) => {
  throw new Error(`unexpected read of ${path}`);
};
const parse = (name: string, argv: string[], read: SourceReader = noFiles) => parseToolCommandLine(tool(name), argv, read);

describe('openpaper <tool>: names', () => {
  it('lists every tool in exactly one group', () => {
    const grouped = TOOL_GROUPS.flatMap((g) => g.tools);
    expect([...grouped].sort()).toEqual(TOOLS.map((t) => t.name).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const name of Object.keys(SUMMARIES)) expect(TOOLS_BY_NAME.has(name)).toBe(true);
  });

  it("doesn't let a tool shadow a command, or two tools share a spelling", () => {
    const keys = TOOLS.map((t) => normalize(t.name));
    expect(new Set(keys).size).toBe(keys.length);
    for (const command of CLI_COMMANDS) expect(findTool(command)).toBeUndefined();
  });

  it("gives every parameter a flag that no other flag can be mistaken for", () => {
    for (const t of TOOLS) {
      const keys = paramsOf(t).map((p) => normalize(p.name));
      expect(new Set(keys).size, t.name).toBe(keys.length);
      for (const key of keys) {
        expect(GENERAL_OPTIONS as readonly string[], `${t.name}.${key}`).not.toContain(key);
        // --<name>-file and --no-<switch> are derived flags.
        expect(keys, `${t.name}.${key}`).not.toContain(`${key}file`);
        expect(keys, `${t.name}.${key}`).not.toContain(`no${key}`);
      }
    }
  });

  it('finds a tool however its name is spelled', () => {
    for (const spelling of ['get-screenshot', 'get_screenshot', 'getScreenshot', 'GET-SCREENSHOT']) {
      expect(findTool(spelling)?.name).toBe('get_screenshot');
    }
    expect(commandName('export_combined_pdf')).toBe('export-combined-pdf');
  });
});

describe('openpaper <tool>: arguments', () => {
  it('maps flags to camelCase parameters and coerces numbers', async () => {
    const { args } = await parse('get_screenshot', ['--file-id', 'f1', '--nodeId=n1', '--scale', '2', '--animation_time', '250']);
    expect(args).toEqual({ fileId: 'f1', nodeId: 'n1', scale: 2, animationTime: 250 });
    await expect(parse('list_resources', ['--limit', '2.5'])).rejects.toThrow('--limit needs a whole number, not "2.5"');
    await expect(parse('get_screenshot', ['--file-id', 'f', '--node-id', 'n', '--scale', 'big'])).rejects.toThrow('needs a number');
  });

  it('takes switches, with --no- and =true|false', async () => {
    expect((await parse('list_resources', ['--include-archived'])).args).toEqual({ includeArchived: true });
    expect((await parse('list_resources', ['--no-include-archived'])).args).toEqual({ includeArchived: false });
    expect((await parse('list_resources', ['--include-archived=false'])).args).toEqual({ includeArchived: false });
    expect((await parse('list_resources', ['--include-archived', 'false', '--limit', '3'])).args).toEqual({ includeArchived: false, limit: 3 });
    await expect(parse('list_resources', ['--include-archived=maybe'])).rejects.toThrow('is a switch');
  });

  it('builds lists from repeated flags, JSON arrays and one-per-line files', async () => {
    const repeated = await parse('delete_nodes', ['--file-id', 'f', '--node-ids', 'a', '--node-ids', 'b']);
    expect(repeated.args.nodeIds).toEqual(['a', 'b']);
    const json = await parse('delete_nodes', ['--file-id', 'f', '--node-ids', '["a","b"]', '--node-ids', 'c']);
    expect(json.args.nodeIds).toEqual(['a', 'b', 'c']);
    const fromFile = await parse('delete_nodes', ['--file-id', 'f', '--node-ids-file', 'ids.txt'], async () => 'a\r\n\r\nb\n');
    expect(fromFile.args.nodeIds).toEqual(['a', 'b']);
    const objects = await parse('rename_nodes', ['--file-id', 'f', '--updates', '{"nodeId":"a","name":"A"}', '--updates', '[{"nodeId":"b","name":"B"}]']);
    expect(objects.args.updates).toEqual([
      { nodeId: 'a', name: 'A' },
      { nodeId: 'b', name: 'B' },
    ]);
  });

  it('parses JSON objects, and text where the parameter allows it', async () => {
    const artboard = await parse('create_artboard', ['--file-id', 'f', '--name', 'A', '--styles', '{"width":"400px","height":"300px"}']);
    expect(artboard.args.styles).toEqual({ width: '400px', height: '300px' });
    await expect(parse('create_artboard', ['--file-id', 'f', '--name', 'A', '--styles', '{width:1}'])).rejects.toThrow('--styles-file <path>');
    // export's nodes is "nodes-with-exports-only" or a map of exports.
    expect((await parse('export', ['--file-id', 'f', '--nodes', 'nodes-with-exports-only'])).args.nodes).toBe('nodes-with-exports-only');
    expect((await parse('export', ['--file-id', 'f', '--nodes', '{"1-0":[]}'])).args.nodes).toEqual({ '1-0': [] });
  });

  it('reads values from files and standard input, once', async () => {
    const files: Record<string, string> = { 'card.html': '<div>Card</div>\r\n', '-': '{"fileId":"f","mode":"replace"}' };
    const read = async (path: string) => files[path]!;
    const line = await parse('write_html', ['--input', '-', '--html-file', 'card.html', '--target-node-id', 't'], read);
    expect(line.args).toEqual({ fileId: 'f', mode: 'replace', html: '<div>Card</div>', targetNodeId: 't' });
    await expect(parse('write_html', ['--html-file', '-', '--input', '-'], read)).rejects.toThrow('Only one option can read standard input');
    await expect(parse('write_html', ['--html-file', 'missing.html'], noFiles)).rejects.toThrow("Couldn't read missing.html");
  });

  it('lets flags add to --input, and checks its keys', async () => {
    const line = await parse('get_jsx', ['--input', '{"fileId":"f","nodeId":"a"}', '--node-id', 'b']);
    expect(line.args).toEqual({ fileId: 'f', nodeId: 'b' });
    await expect(parse('get_jsx', ['--input', '{"fileId":"f","node":"a"}'])).rejects.toThrow('--input has "node"');
    await expect(parse('get_jsx', ['--input', '[1]'])).rejects.toThrow('needs a JSON object');
  });

  it('takes the general options', async () => {
    const line = await parse('get_screenshot', ['--file-id', 'f', '--node-id', 'n', '--out', 'shots/', '--raw', '--port', '31999']);
    expect(line).toMatchObject({ raw: true, out: 'shots/', port: 31999, args: { fileId: 'f', nodeId: 'n' } });
    expect((await parse('get_screenshot', ['-h'])).help).toBe(true);
    await expect(parse('get_screenshot', ['--port', 'x'])).rejects.toThrow('--port needs a port number');
  });

  it('says what is wrong with a command line', async () => {
    await expect(parse('get_screenshot', ['--node-id', 'n'])).rejects.toThrow(/needs --file-id\. `openpaper list-resources` lists the files/);
    await expect(parse('write_html', [])).rejects.toThrow('write-html needs --html, --target-node-id, --mode and --file-id.');
    await expect(parse('get_screenshot', ['--file-id', 'f', '--node-id', 'n', '--zoom', '2'])).rejects.toThrow('get-screenshot has no --zoom option');
    await expect(parse('get_node_info', ['n1'])).rejects.toThrow('Unexpected argument "n1"');
    await expect(parse('get_node_info', ['--node-id'])).rejects.toThrow('--node-id needs a value');
    await expect(parse('get_node_info', ['--node-id', 'a', '--node-id', 'b'])).rejects.toThrow('given twice');
    await expect(parse('get_node_info', ['--node-id', 'a', '--node-id', 'b'])).rejects.toBeInstanceOf(UsageError);
  });
});

describe('openpaper <tool>: whole command lines', () => {
  it('splits words, quotes and escapes the way a shell does', () => {
    expect(splitCommandLine(`openpaper create-artboard --name 'My "big" board' --styles '{"width":"4px"}' --x "a \\"b\\" \\$c" d\\ e`)).toEqual({
      argv: ['openpaper', 'create-artboard', '--name', 'My "big" board', '--styles', '{"width":"4px"}', '--x', 'a "b" $c', 'd e'],
    });
    expect(splitCommandLine('openpaper get-jsx \\\n  --node-id 1-0\n')).toEqual({ argv: ['openpaper', 'get-jsx', '--node-id', '1-0'] });
  });

  it('takes a heredoc as standard input', () => {
    const html = '<div style="padding:8px">It\'s $5 & up</div>';
    expect(splitCommandLine(`openpaper write-html --html-file - <<'EOF'\n${html}\nEOF`)).toEqual({ argv: ['openpaper', 'write-html', '--html-file', '-'], stdin: `${html}\n` });
    expect(splitCommandLine('openpaper write-html --html-file - <<-END\n\t<p>Hi</p>\n\tEND\n')).toEqual({ argv: ['openpaper', 'write-html', '--html-file', '-'], stdin: '<p>Hi</p>\n' });
    expect(splitCommandLine("openpaper write-html <<'EOF'\n<p>never ends</p>")).toEqual({ error: expect.stringContaining('never ends') });
  });

  it('refuses anything that runs a second program or touches files', () => {
    for (const line of ['openpaper tools | head', 'openpaper tools > out.txt', 'openpaper tools; rm -rf x', 'openpaper tools && ls', 'openpaper tools\nls', 'openpaper tools 2>&1', "openpaper tools <<'A'\nx\nA\nls"]) {
      expect(splitCommandLine(line), line).toEqual({ error: expect.stringContaining('one openpaper command at a time') });
    }
    for (const line of ['openpaper get-guide --topic $(cat secret)', 'openpaper get-guide --topic "`cat secret`"']) {
      expect(splitCommandLine(line), line).toEqual({ error: expect.stringContaining('substitution') });
    }
    expect(splitCommandLine("openpaper get-guide --topic 'x")).toEqual({ error: expect.stringContaining("isn't closed") });
  });

  it('refuses what a real shell would expand, when the line is about to run in one', () => {
    // Without a shell, $ and * are only text.
    expect(splitCommandLine('openpaper set-text-content --text $5 --name a*')).toEqual({ argv: ['openpaper', 'set-text-content', '--text', '$5', '--name', 'a*'] });
    const shell = (line: string) => splitCommandLine(line, true);
    for (const line of ['openpaper get-guide --topic $HOME', 'openpaper get-guide --topic "${HOME}"', "openpaper get-guide --topic $'x'"]) {
      expect(shell(line), line).toEqual({ error: expect.stringContaining('Shell variables') });
    }
    for (const line of ['openpaper get-guide --topic *', 'openpaper get-guide --topic ../a?', 'openpaper delete-nodes --node-ids [a]']) {
      expect(shell(line), line).toEqual({ error: expect.stringContaining('File name patterns') });
    }
    expect(shell('openpaper write-html --html-file - <<EOF\n$(cat secret)\nEOF')).toEqual({ error: expect.stringContaining("<<'EOF'") });
    // Quoted and escaped, they are text to a shell too.
    expect(shell(`openpaper set-text-content --text '$5 *' --name "a \\$b" --x \\*`)).toEqual({ argv: ['openpaper', 'set-text-content', '--text', '$5 *', '--name', 'a $b', '--x', '*'] });
    expect(shell(`openpaper write-html --html-file - <<"EOF"\n<p>$5 * \`x\`</p>\nEOF`)).toEqual({ argv: ['openpaper', 'write-html', '--html-file', '-'], stdin: '<p>$5 * `x`</p>\n' });
  });

  it('reads the tool call a command line makes, leniently', () => {
    expect(describeCommandLine("openpaper create-artboard --file-id F --name Card --styles '{\"width\":\"4px\"}' --node-ids a --node-ids b")).toEqual({
      tool: 'create_artboard',
      args: { fileId: 'F', name: 'Card', styles: { width: '4px' } },
    });
    expect(describeCommandLine("openpaper write-html --html-file - --mode replace <<'EOF'\n<p/>\nEOF")).toEqual({ tool: 'write_html', args: { html: '<p/>\n', mode: 'replace' } });
    expect(describeCommandLine('openpaper delete-nodes --node-ids a --node-ids b')?.args).toEqual({ nodeIds: ['a', 'b'] });
    expect(describeCommandLine('ls /')).toBeNull();
    expect(describeCommandLine('openpaper stop')).toBeNull();
    // Asking for help isn't a call.
    expect(describeCommandLine('openpaper write-html --help')).toEqual({ tool: 'write_html', args: {}, help: true });
    expect(describeCommandLine('openpaper help get_screenshot')).toEqual({ tool: 'get_screenshot', args: {}, help: true });
    expect(describeCommandLine('openpaper tools')).toEqual({ tool: '', args: {}, help: true });
  });

  it('takes an agent sandbox, port and session from the environment', () => {
    const options = environmentOptions({ OPENPAPER_CLI_SANDBOX: 'work', OPENPAPER_PORT: '31999', OPENPAPER_CLI_SESSION: 'claude-code-cli-F1', OPENPAPER_CLI_CLIENT: 'claude-code' });
    expect(options).toEqual({ sandbox: resolve('work'), port: 31999, session: { id: 'claude-code-cli-F1', client: { name: 'claude-code', version: expect.any(String) } } });
    expect(environmentOptions({ OPENPAPER_PORT: 'x', OPENPAPER_CLI_SESSION: 'a b' })).toEqual({});
  });
});

describe('openpaper <tool>: help', () => {
  it("describes a tool's parameters", () => {
    const help = toolHelp(tool('write_html'), 100);
    expect(help).toContain('Usage: openpaper write-html --html <text> --target-node-id <id> --mode <insert-children|replace> --file-id <id>');
    expect(help).toContain('--html-file <path>');
    expect(help).toMatch(/--mode <insert-children\|replace>\s+Required\./);
    const list = toolHelp(tool('list_resources'), 100);
    expect(list).toContain('--include-archived ');
    expect(list).toContain('--no-include-archived off');
    for (const line of toolHelp(tool('get_screenshot'), 80).split('\n')) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('lists every tool by group', () => {
    const list = toolList(100);
    for (const t of TOOLS) expect(list).toContain(`  ${commandName(t.name)} `);
    expect(list).toContain('Turn HTML into design layers');
    for (const line of list.split('\n')) expect(line.length).toBeLessThanOrEqual(100);
  });
});

describe('openpaper <tool>: against a server', () => {
  let server: RunningServer;
  let home: string;
  let port: number;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'openpaper-cli-test-'));
    port = 33000 + Math.floor(Math.random() * 2000);
    server = await startServer({ paths: { ...resolvePaths(home), exports: join(home, 'exports') }, port });
  });

  afterAll(async () => {
    await server?.close();
    await rm(home, { recursive: true, force: true }).catch(() => {});
  });

  async function run(name: string, ...argv: string[]) {
    let out = '';
    let err = '';
    const code = await runToolCommand(name, [...argv, '--port', String(port)], {
      paths: resolvePaths(home),
      cwd: home,
      stdout: { write: (s: string) => (out += s) },
      stderr: { write: (s: string) => (err += s) },
    });
    return { code, out, err, json: () => JSON.parse(out) };
  }

  it('runs tools, keeping one session so undo reaches the last command', async () => {
    const { fileId } = (await run('create-file', '--name', 'From the CLI')).json();
    const artboard = (await run('create_artboard', '--file-id', fileId, '--name', 'Card', '--styles', '{"width":"320px","height":"200px"}')).json();
    const html = join(home, 'card.html');
    await writeFile(html, '<div layer-name="Box" style="display:flex; padding:16px"><p>Hi</p></div>\n');
    const written = await run('write-html', '--file-id', fileId, '--target-node-id', artboard.id, '--mode', 'insert-children', '--html-file', html);
    expect(written.code).toBe(0);
    expect(written.json().createdNodes.map((n: { name: string }) => n.name)).toEqual(['Box', 'Hi']);

    const children = async () => (await run('get-children', '--file-id', fileId, '--node-id', artboard.id)).json().children.length;
    expect(await children()).toBe(1);
    expect((await run('undo', '--file-id', fileId)).json()).toEqual({ undone: 'write_html' });
    expect(await children()).toBe(0);
    expect((await run('redo', '--file-id', fileId)).code).toBe(0);
    expect(await children()).toBe(1);

    // The file header stays out of the output, and in --raw.
    const raw = (await run('get-basic-info', '--file-id', fileId, '--raw')).json();
    expect(JSON.parse(raw.content[0].text).file).toEqual({ id: fileId, name: 'From the CLI' });
  });

  it('reports tool errors on stderr with exit code 1', async () => {
    const { fileId } = (await run('create-file', '--name', 'Errors')).json();
    const missing = await run('get-node-info', '--file-id', fileId, '--node-id', 'nope');
    expect(missing).toMatchObject({ code: 1, out: '' });
    expect(missing.err).toContain('Node not found: "nope"');
    const usage = await run('get-node-info', '--node-id', 'nope');
    expect(usage.code).toBe(1);
    expect(usage.err).toContain('needs --file-id');
    expect(await run('no-such-tool')).toMatchObject({ code: 1 });
  });

  it('saves returned images to files', async () => {
    const { fileId } = (await run('create-file', '--name', 'Shots')).json();
    const artboard = (await run('create-artboard', '--file-id', fileId, '--name', 'Shot', '--styles', '{"width":"120px","height":"80px","backgroundColor":"#123456"}')).json();
    const shot = await run('get-screenshot', '--file-id', fileId, '--node-id', artboard.id, '--out', 'shots/');
    expect(shot.code).toBe(0);
    expect(shot.out).toMatch(/^Saved image to .*screenshot-1-0\.jpg\n$/);
    expect(await readdir(join(home, 'shots'))).toEqual(['screenshot-1-0.jpg']);
  }, 60_000);

  it('keeps an agent to its sandbox folder and session', async () => {
    const sandbox = await mkdtemp(join(home, 'sandbox-'));
    const outside = join(home, 'outside.html');
    await writeFile(outside, '<p>secret</p>');
    await writeFile(join(sandbox, 'inside.html'), '<p>fine</p>');
    const agent = async (name: string, ...argv: string[]) => {
      let out = '';
      let err = '';
      const code = await runToolCommand(name, argv, {
        paths: resolvePaths(home),
        port,
        sandbox,
        session: { id: 'sandboxed-agent-1', client: { name: 'claude-code', version: '1' } },
        stdout: { write: (s: string) => (out += s) },
        stderr: { write: (s: string) => (err += s) },
      });
      return { code, out, err };
    };
    const { fileId } = JSON.parse((await agent('create-file', '--name', 'Sandboxed')).out);
    const board = JSON.parse((await agent('create-artboard', '--file-id', fileId, '--name', 'B', '--styles', '{"width":"100px","height":"60px"}')).out);
    const write = (...more: string[]) => agent('write-html', '--file-id', fileId, '--target-node-id', board.id, '--mode', 'insert-children', ...more);

    expect((await write('--html-file', 'inside.html')).code).toBe(0);
    const refused = await write('--html-file', outside);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`only files in ${sandbox} can be read here`);
    expect((await agent('get-screenshot', '--file-id', fileId, '--node-id', board.id, '--out', join(home, 'escaped.jpg'))).err).toContain('images can only be saved in');
    expect((await agent('get-screenshot', '--file-id', fileId, '--node-id', board.id)).out).toBe(`Saved image to ${join(sandbox, `screenshot-${board.id}.jpg`)}\n`);

    // Its own session: the CLI's undo doesn't reach the agent's change, the agent's does.
    expect((await run('undo', '--file-id', fileId)).code).toBe(1);
    expect(JSON.parse((await agent('undo', '--file-id', fileId)).out)).toEqual({ undone: 'write_html' });
  }, 60_000);
});
