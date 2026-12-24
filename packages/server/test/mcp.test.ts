import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resolvePaths } from '../src/paths.ts';
import { startServer, type RunningServer } from '../src/server.ts';

let server: RunningServer;
let client: Client;
let home: string;

type Result = { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean };

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  return (await client.callTool({ name, arguments: args })) as Result;
}

/** Body of a file-scoped result (after the {file, contentHash} header). */
function body(r: Result): any {
  const texts = r.content.filter((c) => c.type === 'text').map((c) => c.text!);
  const last = texts[texts.length - 1]!;
  try {
    return JSON.parse(last);
  } catch {
    return last;
  }
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'openpaper-test-'));
  const port = 31000 + Math.floor(Math.random() * 2000);
  server = await startServer({ paths: { ...resolvePaths(home), exports: join(home, 'exports') }, port });
  client = new Client({ name: 'vitest', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
});

afterAll(async () => {
  await client?.close().catch(() => {});
  await server?.close();
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

describe('OpenPaper MCP server', () => {
  let fileId = '';
  let artboardId = '';

  it('lists Paper-compatible tools and instructions', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(74);
    const names = tools.map((t) => t.name);
    for (const n of ['write_html', 'create_artboard', 'get_screenshot', 'get_jsx', 'finish_working_on_nodes', 'find_nodes', 'set_tokens', 'create_folder', 'move_resources', 'archive_resources', 'unarchive_resources']) {
      expect(names).toContain(n);
    }
    const write = tools.find((t) => t.name === 'write_html')!;
    expect(write.inputSchema.required).toEqual(['html', 'targetNodeId', 'mode', 'fileId']);
    expect(client.getInstructions()).toContain('paper-mcp-instructions');
  });

  it('creates and opens a file', async () => {
    const created = body(await call('create_file', { name: 'Test file' }));
    expect(created.fileId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    fileId = created.fileId;
    const info = body(await call('open_file', { fileId }));
    expect(info.fileName).toBe('Test file');
    expect(info.pageId).toBe('p-1-0');
    expect(info.rootNodeId).toBe('root_node_p-1-0');
    expect(info.artboards).toEqual([]);
  });

  it('returns the file header on file-scoped tools', async () => {
    const r = await call('get_basic_info', { fileId });
    const head = JSON.parse(r.content[0]!.text!);
    expect(head.file).toEqual({ id: fileId, name: 'Test file' });
    expect(head.contentHash.tokens).toMatch(/^[0-9a-f]{8}$/);
  });

  it('creates an artboard and writes HTML into it', async () => {
    const board = body(await call('create_artboard', { fileId, name: 'Desktop', styles: { width: '1440px', height: '900px', backgroundColor: '#ffffff' } }));
    expect(board.id).toBe('1-0');
    expect(board).toMatchObject({ name: 'Desktop', worldX: 0, worldY: 0, width: 1440, height: 900 });
    artboardId = board.id;

    const written = body(
      await call('write_html', {
        fileId,
        targetNodeId: artboardId,
        mode: 'insert-children',
        html: '<div layer-name="Hero" style="display:flex; flex-direction:column; gap:12px; padding:64px"><h1 style="font-size:56px; font-weight:700; color:#111; font-family: Inter">Design with agents</h1><p style="font-size:18px; color:#555">Everything is HTML and CSS.</p></div>',
      })
    );
    expect(written.createdNodes.map((n: { component: string }) => n.component)).toEqual(['Frame', 'Text', 'Text']);
    expect(written.createdNodes[0].name).toBe('Hero');
    expect(written.createdNodes[1].name).toBe('Design with agents');
  });

  it('summarizes the tree', async () => {
    const tree = body(await call('get_tree_summary', { fileId, nodeId: artboardId }));
    expect(tree.summary.split('\n')[0]).toMatch(/^Frame "Desktop" \(1-0\) 1440×900$/);
    expect(tree.summary).toContain('Text "Design with agents"');
    expect(tree.depth).toBe(3);
  });

  it('updates styles and reports inert ones', async () => {
    const r = body(await call('update_styles', { fileId, updates: [{ nodeIds: ['2-0'], styles: { gap: '24px', flexGrow: 1 } }, { nodeIds: ['nope'], styles: { color: 'red' } }] }));
    expect(r.updates[0]).toEqual({ nodeId: '2-0' });
    expect(r.errors[0]).toEqual({ nodeId: 'nope', error: 'Node not found: nope' });
    const styles = body(await call('get_computed_styles', { fileId, nodeIds: ['2-0', 'missing'] }));
    expect(styles.styles['2-0'].gap).toBe('24px');
    expect(styles.styles.missing).toBeNull();
  });

  it('finds nodes by color equivalence and text', async () => {
    const byColor = body(await call('find_nodes', { fileId, filters: [{ styleName: 'color', styleValue: 'rgb(17, 17, 17)' }] }));
    expect(byColor.nodes.map((n: { id: string }) => n.id)).toEqual(['3-0']);
    const byText = body(await call('find_nodes', { fileId, textValue: '*html and css*' }));
    expect(byText.count).toBe(1);
  });

  it('generates JSX in both formats', async () => {
    const inline = body(await call('get_jsx', { fileId, nodeId: '2-0', format: 'inline-styles', includeNodeIds: false }));
    expect(inline).toContain("fontSize: '56px'");
    expect(inline).toContain('Design with agents');
    const tw = body(await call('get_jsx', { fileId, nodeId: '2-0' }));
    expect(tw).toContain('id="2-0"');
    expect(tw).toContain('flex');
  });

  it('manages design tokens', async () => {
    const created = body(
      await call('create_tokens', {
        fileId,
        tokens: [
          { type: 'color', name: '--color-primary', value: '#3b82f6' },
          { type: 'spacing', name: '--spacing-4', value: 16 },
          { type: 'color', name: '--color-accent', value: 'var(--color-primary)' },
          { type: 'color', name: '--color-bad', value: 'not-a-color' },
        ],
      })
    );
    expect(created.tokens.slice(0, 3).map((t: { result: string }) => t.result)).toEqual(['created', 'created', 'created']);
    expect(created.tokens[3]).toEqual({ result: 'error', message: 'Invalid value "not-a-color" for token type "color".' });
    const css = body(await call('get_tokens', { fileId, format: 'css' }));
    expect(css).toBe(':root {\n  --color-primary: #3b82f6;\n  --color-accent: var(--color-primary);\n  --spacing-4: 16px;\n}\n');
    await call('update_styles', { fileId, updates: [{ nodeIds: ['3-0'], styles: { color: 'var(--color-primary)' } }] });
    const renamed = body(await call('set_tokens', { fileId, tokens: [{ name: '--color-primary', newName: '--color-brand' }] }));
    expect(renamed.tokens[0]).toEqual({ name: '--color-brand', result: 'updated' });
    const styles = body(await call('get_computed_styles', { fileId, nodeIds: ['3-0'] }));
    expect(styles.styles['3-0'].color).toBe('var(--color-brand)');
  });

  it('duplicates, moves, renames and deletes nodes', async () => {
    const dup = body(await call('duplicate_nodes', { fileId, nodes: [{ id: artboardId }] }));
    const copy = dup.duplicatedNodes[0];
    expect(copy.sourceId).toBe(artboardId);
    expect(copy.worldX).toBe(1520);
    expect(Object.keys(copy.descendantIdMap)).toHaveLength(3);

    const moved = body(await call('move_nodes', { fileId, moves: [{ nodeId: '4-0', before: '3-0' }] }));
    expect(moved.moves[0]).toMatchObject({ nodeId: '4-0', parentId: '2-0', index: 0 });

    const renamed = body(await call('rename_nodes', { fileId, updates: [{ nodeId: '4-0', name: 'Subtitle' }] }));
    expect(renamed.updates[0]).toEqual({ nodeId: '4-0', name: 'Subtitle' });

    const text = body(await call('set_text_content', { fileId, updates: [{ nodeId: '4-0', textContent: 'Real HTML. Real CSS.' }, { nodeId: '2-0', textContent: 'x' }] }));
    expect(text.errors[0].error).toBe('Node "Hero" is a Frame, not a Text node');

    const del = body(await call('delete_nodes', { fileId, nodeIds: [copy.newId] }));
    expect(del.deletedNodeIds).toEqual([copy.newId]);
    const missing = await call('get_node_info', { fileId, nodeId: copy.newId });
    expect(missing.isError).toBe(true);
  });

  it('keeps mixed text styles as runs', async () => {
    const written = body(
      await call('write_html', {
        fileId,
        targetNodeId: '2-0',
        mode: 'insert-children',
        html: '<p style="font-size:14px; color:#555">I share prompts via <a style="font-weight:600; text-decoration:underline">@geek updates</a> on Instagram.</p>',
      })
    );
    expect(written.createdNodes.map((n: { component: string }) => n.component)).toEqual(['Text']);
    const id = written.createdNodes[0].id;
    const info = body(await call('get_node_info', { fileId, nodeId: id }));
    expect(info.textContent).toBe('I share prompts via @geek updates on Instagram.');
    expect(info.textRuns).toEqual([{ text: 'I share prompts via ' }, { text: '@geek updates', styles: { fontWeight: '600', textDecoration: 'underline' } }, { text: ' on Instagram.' }]);
    expect(body(await call('find_nodes', { fileId, textValue: '*via @geek*' })).count).toBe(1);

    const rich = body(
      await call('set_text_content', {
        fileId,
        updates: [{ nodeId: id, runs: [{ text: 'Made with ' }, { text: 'love', styles: { color: '#FF3E3E', fontWeight: 700, lineHeight: '20px' } }] }],
      })
    );
    expect(rich.updates[0]).toEqual({
      nodeId: id,
      textContent: 'Made with love',
      textRuns: [{ text: 'Made with ' }, { text: 'love', styles: { color: '#FF3E3E', fontWeight: '700' } }],
      ignoredStyles: ['lineHeight'],
    });
    // update_styles changes the paragraph; the styled part keeps its override.
    await call('update_styles', { fileId, updates: [{ nodeIds: [id], styles: { color: '#111111' } }] });
    const edited = body(await call('get_node_info', { fileId, nodeId: id }));
    expect(edited.textRuns[1].styles.color).toBe('#FF3E3E');

    const inline = body(await call('get_jsx', { fileId, nodeId: id, format: 'inline-styles', includeNodeIds: false }));
    expect(inline).toContain("Made with <span style={{ color: '#FF3E3E', fontWeight: 700 }}>love</span>");
    expect(body(await call('get_jsx', { fileId, nodeId: id }))).toMatch(/Made with <span className="[^"]+">love<\/span>/);

    const bad = body(await call('set_text_content', { fileId, updates: [{ nodeId: id, textContent: 'nope', runs: [{ text: 'x' }] }, { nodeId: id }] }));
    expect(bad.errors.map((e: { error: string }) => e.error)).toEqual(['textContent differs from the text of runs: give only runs', 'Give textContent or runs']);

    const plain = body(await call('set_text_content', { fileId, updates: [{ nodeId: id, textContent: 'Plain again' }] }));
    expect(plain.updates[0]).toEqual({ nodeId: id, textContent: 'Plain again' });
    expect(body(await call('get_node_info', { fileId, nodeId: id })).textRuns).toBeUndefined();
    await call('delete_nodes', { fileId, nodeIds: [id] });
  });

  it('writes and edits lists', async () => {
    const written = body(await call('write_html', { fileId, targetNodeId: '2-0', mode: 'insert-children', html: '<ul style="font-size: 16px; line-height: 26px"><li>Works offline</li><li>Your files<ol><li>No account</li></ol></li></ul>' }));
    const id = written.createdNodes[0].id;
    const read = async () => body(await call('get_node_info', { fileId, nodeId: id }));
    const info = await read();
    expect(info.component).toBe('Text');
    expect(info.textContent).toBe('Works offline\nYour files\nNo account');
    expect(info.textLists).toEqual([{ type: 'bullet' }, { type: 'bullet' }, { type: 'number', level: 1 }]);
    const set = async (update: Record<string, unknown>) => body(await call('set_text_content', { fileId, updates: [{ nodeId: id, ...update }] }));
    expect((await set({ textContent: 'a\nb\nc' })).updates[0].textLists).toEqual(info.textLists);
    expect((await set({ list: 'number' })).updates[0]).toEqual({ nodeId: id, textContent: 'a\nb\nc', textLists: [{ type: 'number' }, { type: 'number' }, { type: 'number', level: 1 }] });
    expect((await set({ textContent: 'Intro\na', textLists: [null, { type: 'bullet' }] })).updates[0].textLists).toEqual([null, { type: 'bullet' }]);
    expect(body(await call('get_jsx', { fileId, nodeId: id }))).toMatch(/<div>Intro<\/div>\s*<ul className="[^"]*list-disc[^"]*">\s*<li>a<\/li>/);
    expect((await set({ textLists: [null] })).errors[0].error).toBe('textLists has 1 entries, but the text has 2 line(s)');
    expect((await set({ list: 'none' })).updates[0]).toEqual({ nodeId: id, textContent: 'Intro\na' });
    await call('undo', { fileId });
    expect((await read()).textLists).toEqual([null, { type: 'bullet' }]);
    await call('delete_nodes', { fileId, nodeIds: [id] });
  });

  it('manages pages', async () => {
    const page = body(await call('create_page', { fileId, name: 'Mobile', icon: 'design' }));
    expect(page).toEqual({ pageId: 'p-2-0', name: 'Mobile', icon: 'design' });
    const arranged = body(await call('arrange_pages', { fileId, order: ['p-2-0', { type: 'divider' }, 'p-1-0'] }));
    expect(arranged.pages.map((p: { type: string }) => p.type)).toEqual(['page', 'divider', 'page']);
    const bad = await call('arrange_pages', { fileId, order: ['p-2-0'] });
    expect(bad.isError).toBe(true);
    expect(body(bad)).toContain('Nothing was changed:');
  });

  it('validates arguments like Paper', async () => {
    const r = await call('get_node_info', { fileId });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^Invalid arguments for tool get_node_info:/);
    const bad = await call('get_basic_info', { fileId: 'not a file id' });
    expect(bad.content[0]!.text).toBe('Invalid fileId "not a file id". Expected an OpenPaper file id, /file/<id> route, or file URL.');
  });

  it('serves guides', async () => {
    const guide = await call('get_guide', { topic: 'paper-mcp-instructions' });
    expect(guide.content[0]!.text).toContain('Review checkpoints');
    const unknown = await call('get_guide', { topic: 'nope' });
    expect(unknown.content[0]!.text).toContain('Unknown guide topic: "nope"');
  });

  it('takes screenshots with a headless browser', async () => {
    if (!server.env.render.canRender) return;
    const shot = await call('get_screenshot', { fileId, nodeId: artboardId });
    expect(shot.isError).toBeFalsy();
    const image = shot.content.find((c) => c.type === 'image')!;
    expect(image.mimeType).toBe('image/jpeg');
    expect(image.data!.length).toBeGreaterThan(1000);
    const info = body(await call('get_node_info', { fileId, nodeId: '3-0' }));
    expect(info.width).toBeGreaterThan(100);
    expect(info.worldX).toBe(64);
  });

  it('exports rasters sized from the measured node', async () => {
    if (!server.env.render.canRender) return;
    const r = body(await call('export', { fileId, nodes: { [artboardId]: [{ format: 'png', scale: '200w' }] } }));
    expect(r.errors).toBeUndefined();
    const png = await readFile(r.exports[0].filePath);
    // PNG IHDR: width at byte 16.
    expect(png.readUInt32BE(16)).toBe(200);
  });

  it('replaces an artboard where it is on the canvas', async () => {
    const board = body(await call('create_artboard', { fileId, name: 'Mobile', styles: { width: '390px', height: '844px' } }));
    // Somewhere no free-spot search would pick.
    await call('update_styles', { fileId, updates: [{ nodeIds: [board.id], styles: { left: '5000px', top: '3000px' } }] });
    board.worldX = 5000;
    board.worldY = 3000;
    const written = body(await call('write_html', { fileId, targetNodeId: board.id, mode: 'replace', html: '<div layer-name="Mobile v2" style="width:390px;height:700px"></div>' }));
    expect(written.createdNodes[0]).toMatchObject({ name: 'Mobile v2', worldX: board.worldX, worldY: board.worldY });
  });

  it('finishes working', async () => {
    const r = body(await call('finish_working_on_nodes', { fileId }));
    expect(r).toBe('OK');
  });
});

/** The rest of what the app does, through tools: folders, pages, layers, comments, undo, versions, live sites. */
describe('OpenPaper features through MCP', () => {
  let fileId = '';
  let boardId = '';

  const resources = async (args: Record<string, unknown> = {}) => body(await call('list_resources', { limit: 200, ...args })).resources as Array<Record<string, any>>;

  it('creates folders and files inside them', async () => {
    const folder = body(await call('create_folder', { name: '  Client work  ' }));
    expect(folder).toMatchObject({ name: 'Client work' });
    expect(folder.parentId).toBeUndefined();
    const inner = body(await call('create_folder', { name: 'Drafts', parentId: folder.folderId }));
    expect(inner.parentId).toBe(folder.folderId);
    const file = body(await call('create_file', { name: 'Landing', parentId: inner.folderId }));
    expect(file).toMatchObject({ name: 'Landing', parentId: inner.folderId });
    fileId = file.fileId;

    const inside = await resources({ parentId: inner.folderId });
    expect(inside.map((r) => r.id)).toEqual([fileId]);
    expect((await resources({ parentId: 'root' })).map((r) => r.id)).toContain(folder.folderId);
    expect((await call('create_file', { parentId: 'nope' })).isError).toBe(true);
  });

  it('moves files and folders, all or nothing', async () => {
    const all = await resources();
    const outer = all.find((r) => r.name === 'Client work')!;
    const drafts = all.find((r) => r.name === 'Drafts')!;
    // A folder can't go inside itself; nothing moves when one item can't.
    const spare = body(await call('create_file', { name: 'Spare' })).fileId;
    const refused = await call('move_resources', { resourceIds: [spare, outer.id], parentId: drafts.id });
    expect(refused.isError).toBe(true);
    expect(body(refused)).toMatch(/itself/);
    expect((await resources()).find((r) => r.id === spare)!.parentId).toBeUndefined();
    // A folder and something inside it: pass one or the other.
    expect((await call('move_resources', { resourceIds: [drafts.id, fileId], parentId: 'root' })).isError).toBe(true);

    const moved = body(await call('move_resources', { resourceIds: [fileId], parentId: 'root' }));
    expect(moved.moved).toEqual([{ id: fileId, name: 'Landing', type: 'file' }]);
    const again = body(await call('move_resources', { resourceIds: [fileId], parentId: 'root' }));
    expect(again.moved).toEqual([]);
    expect(again.alreadyInFolder).toHaveLength(1);
    await call('move_resources', { resourceIds: [fileId], parentId: drafts.id });
  });

  it('archives and unarchives, folders with their contents', async () => {
    const all = await resources();
    const outer = all.find((r) => r.name === 'Client work')!;
    const drafts = all.find((r) => r.name === 'Drafts')!;
    const archived = body(await call('archive_resources', { resourceIds: [outer.id] }));
    expect(archived.archived.map((r: any) => r.id)).toEqual([outer.id]);
    const visible = await resources();
    expect(visible.some((r) => [outer.id, drafts.id, fileId].includes(r.id))).toBe(false);
    const withArchived = await resources({ includeArchived: true });
    expect(withArchived.find((r) => r.id === fileId)).toMatchObject({ archived: true });
    // Still a file: tools keep working on it.
    expect((await call('get_basic_info', { fileId })).isError).toBeFalsy();

    // The inner folder comes back on its own: its folder stays archived, so it goes to the top level.
    const back = body(await call('unarchive_resources', { resourceIds: [drafts.id] }));
    expect(back.unarchived).toEqual([{ id: drafts.id, name: 'Drafts', type: 'folder' }]);
    expect((await resources()).find((r) => r.id === fileId)).toMatchObject({ parentId: drafts.id });
    expect((await call('unarchive_resources', { resourceIds: [drafts.id] })).isError).toBe(true);
    body(await call('unarchive_resources', { resourceIds: [outer.id] }));
    expect((await resources()).find((r) => r.id === outer.id)).toBeDefined();
  });

  it('copies and deletes pages, and colors their canvas', async () => {
    const info = body(await call('open_file', { fileId }));
    boardId = body(await call('create_artboard', { fileId, name: 'Board', styles: { width: '400px', height: '300px' } })).id;
    const copy = body(await call('duplicate_page', { fileId, pageId: info.pageId, name: 'Variant' }));
    expect(copy.name).toBe('Variant');
    const copyInfo = body(await call('get_basic_info', { fileId, pageId: copy.pageId }));
    expect(copyInfo.artboards).toHaveLength(1);

    const colored = body(await call('update_pages', { fileId, updates: [{ pageId: copy.pageId, canvasColor: '#101010' }, { pageId: info.pageId, canvasColor: 'not a color!' }] }));
    expect(colored.updates[0].canvasColor).toBe('#101010');
    expect(colored.errors).toHaveLength(1);

    const deleted = body(await call('delete_pages', { fileId, pageIds: [copy.pageId] }));
    expect(deleted.deletedPageIds).toEqual([copy.pageId]);
    const last = body(await call('delete_pages', { fileId, pageIds: [info.pageId] }));
    expect(last.errors[0].error).toMatch(/last page/);
  });

  it('groups, ungroups, hides and locks layers', async () => {
    const created = body(await call('write_html', { fileId, targetNodeId: boardId, mode: 'insert-children', html: '<p>One</p>' })).createdNodes;
    const second = body(await call('write_html', { fileId, targetNodeId: boardId, mode: 'insert-children', html: '<p>Two</p>' })).createdNodes;
    const ids = [created[0].id, second[0].id];
    const group = body(await call('group_nodes', { fileId, nodeIds: ids, name: 'Pair', styles: { padding: '8px' } }));
    expect(group).toMatchObject({ name: 'Pair', parentId: boardId, childIds: ids });
    expect(body(await call('get_computed_styles', { fileId, nodeIds: [group.groupId] })).styles[group.groupId]).toMatchObject({ padding: '8px' });

    const props = body(await call('set_node_properties', { fileId, updates: [{ nodeIds: [ids[0]], isVisible: false, isLocked: true }, { nodeIds: [ids[1]], loop: false }] }));
    expect(props.updates).toEqual([{ nodeId: ids[0], isVisible: false, isLocked: true }]);
    expect(props.errors[0].error).toMatch(/Video and Lottie/);
    expect(body(await call('get_node_info', { fileId, nodeId: ids[0] }))).toMatchObject({ isVisible: false, isLocked: true });

    const ungrouped = body(await call('ungroup_nodes', { fileId, nodeIds: [group.groupId, ids[0]] }));
    expect(ungrouped.childIds).toEqual(ids);
    expect(ungrouped.errors).toHaveLength(1);
    expect(body(await call('get_children', { fileId, nodeId: boardId })).children.map((c: any) => c.id)).toEqual(ids);
  });

  it('sets guides, vector colours and masks, and scales a layer with its contents', async () => {
    const html = '<div style="position:absolute;left:10px;top:10px;width:100px;height:60px;border-radius:8px"><p>Big</p></div><svg style="position:absolute;left:60px;top:20px" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="red" stroke-width="2"><path d="M4 12h16"/></svg>';
    const stage = body(await call('create_artboard', { fileId, name: 'Stage', styles: { width: '300px', height: '200px', display: 'block', position: 'relative' } }));
    const stageId = stage.id ?? stage.nodeId ?? stage.artboardId;
    await call('write_html', { fileId, targetNodeId: stageId, mode: 'insert-children', html });
    const [frame, icon] = body(await call('get_children', { fileId, nodeId: stageId })).children;
    const guides = [{ type: 'columns', count: 4, gutter: 16, margin: 20 }, { type: 'grid', size: 8 }];

    const set = body(
      await call('set_node_properties', {
        fileId,
        updates: [
          { nodeIds: [stageId], layoutGuides: guides },
          { nodeIds: [icon.id], vectorStroke: 'var(--ink)', vectorStrokeWidth: 3 },
          { nodeIds: [frame.id], scale: 1.5 },
          { nodeIds: [frame.id], vectorFill: 'red' },
        ],
      })
    );
    expect(set.errors).toEqual([{ nodeId: frame.id, error: expect.stringMatching(/not a vector layer/) }]);
    expect(body(await call('get_node_info', { fileId, nodeId: stageId })).layoutGuides).toEqual(guides);
    expect(body(await call('get_node_info', { fileId, nodeId: icon.id })).vector).toMatchObject({ fill: null, stroke: 'var(--ink)', strokeWidth: 3 });
    expect(body(await call('get_computed_styles', { fileId, nodeIds: [frame.id] })).styles[frame.id]).toMatchObject({ width: '150px', borderRadius: '12px', left: '10px' });

    const mask = await call('group_nodes', { fileId, nodeIds: [frame.id, icon.id], mask: true, name: 'Badge' });
    const masked = body(mask);
    expect(masked).toMatchObject({ name: 'Badge', parentId: stageId, childIds: [frame.id, icon.id] });
    expect(body(await call('get_computed_styles', { fileId, nodeIds: [masked.groupId] })).styles[masked.groupId]).toMatchObject({ overflow: 'clip', borderRadius: '12px' });

    const page = body(await call('get_basic_info', { fileId }));
    const updated = body(await call('update_pages', { fileId, updates: [{ pageId: page.pageId, guides: { x: [200, 100, 100] } }] }));
    expect(updated.updates[0].guides).toEqual({ x: [100, 200], y: [] });
    expect(body(await call('get_basic_info', { fileId })).guides).toEqual({ x: [100, 200], y: [] });
    await call('update_pages', { fileId, updates: [{ pageId: page.pageId, guides: null }] });
    expect(body(await call('get_basic_info', { fileId })).guides).toBeUndefined();
    await call('delete_nodes', { fileId, nodeIds: [stageId] });
  });

  it('keeps artboards together in a section', async () => {
    const board = async (name: string, more = {}) => body(await call('create_artboard', { fileId, name, styles: { width: '200px', height: '100px' }, ...more }));
    const a = await board('Sign in');
    const section = body(await call('create_section', { fileId, name: 'Login', nodeIds: [a.id], styles: { backgroundColor: '#E8F1FF' } }));
    expect(section).toMatchObject({ name: 'Login', width: 280, height: 180, childIds: [a.id], worldX: a.worldX - 40, worldY: a.worldY - 40 });

    const b = await board('Sign up', { sectionId: section.id });
    expect(b).toMatchObject({ worldX: a.worldX + 240, worldY: a.worldY });
    const loose = await board('Reset');
    const moved = body(await call('move_nodes', { fileId, moves: [{ nodeId: loose.id, parentId: section.id }, { nodeId: section.id, parentId: boardId }] }));
    expect(moved.moves).toHaveLength(1);
    expect(moved.errors[0].error).toMatch(/section/);
    const copy = body(await call('duplicate_nodes', { fileId, nodes: [{ id: b.id }] })).duplicatedNodes[0];

    const info = body(await call('get_basic_info', { fileId }));
    const inside = info.artboards.filter((x: any) => x.sectionId === section.id);
    expect(inside.map((x: any) => x.id).sort()).toEqual([a.id, b.id, loose.id, copy.newId].sort());
    const held = info.sections.find((x: any) => x.id === section.id);
    for (const x of inside) {
      expect(x.worldX - held.worldX).toBeGreaterThanOrEqual(40);
      expect(held.worldX + held.width - x.worldX - x.width).toBeGreaterThanOrEqual(40);
      expect(held.worldY + held.height - x.worldY - x.height).toBeGreaterThanOrEqual(40);
      for (const y of inside) if (x !== y) expect(Math.abs(x.worldX - y.worldX) >= 240 || Math.abs(x.worldY - y.worldY) >= 140).toBe(true);
    }
    expect((await call('create_section', { fileId, nodeIds: [section.id, boardId, 'nope'] })).isError).toBe(true);
    expect((await call('create_artboard', { fileId, name: 'X', sectionId: a.id, styles: { width: '10px', height: '10px' } })).isError).toBe(true);

    const out = body(await call('ungroup_nodes', { fileId, nodeIds: [section.id] })).childIds;
    expect(body(await call('get_node_info', { fileId, nodeId: a.id }))).toMatchObject({ worldX: a.worldX, worldY: a.worldY });
    await call('delete_nodes', { fileId, nodeIds: out });
  });

  it('makes components and places instances that follow them', async () => {
    const stage = body(await call('create_artboard', { fileId, name: 'Shop', styles: { width: '600px', height: '400px', display: 'flex', gap: '8px' } })).id;
    await call('write_html', { fileId, targetNodeId: stage, mode: 'insert-children', html: '<div layer-name="Button" style="display:flex;padding:8px;background:#0000ff"><span style="color:#fff">Buy</span></div>' });
    const [frameId] = body(await call('get_node_info', { fileId, nodeId: stage })).childIds;
    const button = body(await call('create_component', { fileId, nodeIds: [frameId] }));
    expect(button).toMatchObject({ id: frameId, name: 'Button' });
    expect((await call('create_component', { fileId, nodeIds: [frameId] })).isError).toBe(true);

    const placed = body(await call('create_instances', { fileId, componentId: frameId, instances: [{ parentId: stage }, { parentId: stage, index: 0 }, {}] })).instances;
    expect(body(await call('get_node_info', { fileId, nodeId: stage })).childIds).toEqual([placed[1].id, frameId, placed[0].id]);
    const label = placed[0].descendantIdMap[button.childIds[0]];
    await call('set_text_content', { fileId, updates: [{ nodeId: label, textContent: 'Sell' }] });
    await call('update_styles', { fileId, updates: [{ nodeIds: [frameId], styles: { backgroundColor: '#ff0000' } }] });
    const css = body(await call('get_computed_styles', { fileId, nodeIds: placed.map((p: any) => p.id) }));
    expect(JSON.stringify(css).match(/#ff0000|rgb\(255, 0, 0\)/gi)).toHaveLength(3);
    expect(body(await call('get_node_info', { fileId, nodeId: label }))).toMatchObject({ textContent: 'Sell', inInstance: placed[0].id, overrides: ['text'] });
    const info = body(await call('get_basic_info', { fileId }));
    expect(info.components).toMatchObject([{ id: frameId, name: 'Button', instanceCount: 3 }]);

    expect(body(await call('delete_nodes', { fileId, nodeIds: [label] }))).toEqual({ deletedNodeIds: [], hiddenNodeIds: [label] });
    const denied = body(await call('move_nodes', { fileId, moves: [{ nodeId: label, parentId: stage }, { nodeId: placed[0].id, parentId: stage, index: 0 }] }));
    expect(denied.errors[0].error).toMatch(/instance of "Button"/);
    expect(body(await call('update_instances', { fileId, nodeIds: [placed[0].id, stage], action: 'reset' })).errors[0].error).toMatch(/not an instance/);
    expect(body(await call('get_node_info', { fileId, nodeId: label }))).toMatchObject({ textContent: 'Buy', isVisible: true });
    await call('update_instances', { fileId, nodeIds: [placed[0].id], action: 'detach' });
    expect(body(await call('get_node_info', { fileId, nodeId: placed[0].id })).instanceOf).toBeUndefined();
    await call('undo', { fileId });
    expect(body(await call('get_node_info', { fileId, nodeId: placed[0].id })).instanceOf.componentId).toBe(frameId);
    expect((await call('update_instances', { fileId, nodeIds: [placed[0].id], action: 'swap' })).isError).toBe(true);
    await call('delete_nodes', { fileId, nodeIds: [stage, placed[2].id] });
  });

  it('combines shapes and changes their paths', async () => {
    const html = '<div style="position:absolute;left:20px;top:20px;width:60px;height:60px;background:#ff0000"></div><div style="position:absolute;left:50px;top:50px;width:60px;height:60px;background:#0000ff;border-radius:50%"></div><p style="position:absolute;left:0;top:0">Hi</p>';
    const stageId = body(await call('create_artboard', { fileId, name: 'Shapes', styles: { width: '300px', height: '200px', display: 'block', position: 'relative' } })).id;
    await call('write_html', { fileId, targetNodeId: stageId, mode: 'insert-children', html });
    const [square, dot, text] = body(await call('get_children', { fileId, nodeId: stageId })).children;

    const refused = await call('combine_shapes', { fileId, nodeIds: [square.id, text.id], operation: 'union' });
    expect(refused.isError).toBe(true);
    const cut = body(await call('combine_shapes', { fileId, nodeIds: [dot.id, square.id], operation: 'subtract', name: 'Bite' }));
    expect(cut).toMatchObject({ name: 'Bite', component: 'SVG', parentId: stageId, vector: { fill: '#ff0000', viewBox: [0, 0, 60, 60] } });
    expect(cut.replacedNodeIds.sort()).toEqual([square.id, dot.id].sort());

    const info = body(await call('get_node_info', { fileId, nodeId: cut.nodeId }));
    expect(info.vector.paths).toEqual([{ index: 0, d: expect.stringMatching(/^M.*C.*Z$/) }]);
    const moved = body(await call('set_vector_paths', { fileId, nodeId: cut.nodeId, paths: [{ index: 0, d: 'M10 0H60V80H10Z' }] }));
    expect(moved.vector).toMatchObject({ viewBox: [10, 0, 50, 80], paths: [{ index: 0, d: expect.any(String) }] });
    expect(body(await call('get_node_info', { fileId, nodeId: cut.nodeId }))).toMatchObject({ x: 30, y: 20, width: 50, height: 80 });
    expect((await call('set_vector_paths', { fileId, nodeId: cut.nodeId, paths: [{ index: 0, d: 'nonsense' }] })).isError).toBe(true);
    expect((await call('set_vector_paths', { fileId, nodeId: cut.nodeId, paths: [{ index: 4, d: 'M0 0H1' }] })).isError).toBe(true);
    expect(body(await call('set_vector_paths', { fileId, nodeId: cut.nodeId, paths: [{ index: 0, d: '' }] }))).toMatchObject({ deleted: true });
    await call('delete_nodes', { fileId, nodeIds: [stageId] });
  });

  it("comments under the agent's own name", async () => {
    const thread = body(await call('create_comment_thread', { fileId, nodeId: boardId, text: 'Is this the final copy?' }));
    expect(thread.authorUserId).toMatch(/^agent-/);
    const reply = body(await call('reply_to_comment_thread', { fileId, commentThreadId: thread.commentThreadId, text: 'Updated the heading.' }));
    expect(reply.messageCount).toBe(2);
    const full = body(await call('get_comment_thread', { fileId, commentThreadId: thread.commentThreadId }));
    expect(full.messages.map((m: any) => m.authorDisplayName)).toEqual([thread.authorDisplayName, thread.authorDisplayName]);
    expect(full.node.id).toBe(boardId);
    expect((await call('create_comment_thread', { fileId, pageId: 'p-1-0', text: 'Where?' })).isError).toBe(true);
  });

  it('undoes and redoes only its own changes', async () => {
    await call('rename_nodes', { fileId, updates: [{ nodeId: boardId, name: 'Renamed' }] });
    expect(body(await call('undo', { fileId })).undone).toBe('rename_nodes');
    expect(body(await call('get_node_info', { fileId, nodeId: boardId })).name).toBe('Board');
    expect(body(await call('redo', { fileId })).redone).toBe('rename_nodes');
    expect(body(await call('get_node_info', { fileId, nodeId: boardId })).name).toBe('Renamed');
    expect((await call('redo', { fileId })).isError).toBe(true);
  });

  it('keeps versions in a Git repository', async () => {
    try {
      execFileSync('git', ['--version']);
    } catch {
      return; // No Git on this machine.
    }
    expect(body(await call('get_version_history', { fileId }))).toMatchObject({ tracked: false });
    expect((await call('save_version', { fileId, message: 'x' })).isError).toBe(true);
    const dir = join(home, 'repos', 'landing');
    const started = body(await call('start_version_control', { fileId, folder: dir }));
    expect(started.status).toMatchObject({ tracked: true, branch: 'main' });
    const first = body(await call('get_version_history', { fileId }));
    expect(first.commits).toHaveLength(1);

    await call('rename_nodes', { fileId, updates: [{ nodeId: boardId, name: 'Hero' }] });
    const saved = body(await call('save_version', { fileId, message: 'Name the hero' }));
    expect(saved.warning).toBeUndefined();
    const history = body(await call('get_version_history', { fileId }));
    expect(history.commits.map((c: any) => c.subject)).toEqual(['Name the hero', first.commits[0].subject]);
    expect(history.branches.map((b: any) => b.name)).toEqual(['main']);

    const restored = body(await call('restore_version', { fileId, commit: first.commits[0].hash }));
    expect(restored.restored.hash).toBe(first.commits[0].hash);
    expect(body(await call('get_node_info', { fileId, nodeId: boardId })).name).toBe('Renamed');
    await call('restore_version', { fileId, discardChanges: true });
    expect(body(await call('get_node_info', { fileId, nodeId: boardId })).name).toBe('Hero');

    const branched = body(await call('switch_branch', { fileId, name: 'explore', create: true }));
    expect(branched.status.branch).toBe('explore');
    expect((await call('sync_versions', { fileId, direction: 'push' })).isError).toBe(true); // no remote

    const opened = body(await call('open_design_folder', { path: dir }));
    expect(opened.fileId).toBe(fileId);
    const stopped = body(await call('stop_version_control', { fileId }));
    expect(stopped).toMatchObject({ tracked: false });
    expect(body(await call('get_version_history', { fileId }))).toMatchObject({ tracked: false });
  }, 60_000);

  it('adds, edits and removes live sites', async () => {
    const folder = join(home, 'site-project');
    await mkdir(folder, { recursive: true });
    const site = body(await call('add_live_site', { url: 'localhost:5199', folder, name: 'Shop' }));
    expect(site).toMatchObject({ name: 'Shop', url: 'http://localhost:5199', folder });
    expect(site.editorUrl).toContain(`#/site/${site.siteId}`);
    expect(body(await call('list_live_sites')).sites.map((s: any) => s.siteId)).toEqual([site.siteId]);
    expect(body(await call('update_live_site', { siteId: site.siteId, name: 'Store' })).name).toBe('Store');
    expect((await call('add_live_site', { url: 'localhost:5199', folder: join(home, 'missing') })).isError).toBe(true);
    expect(body(await call('remove_live_site', { siteId: site.siteId })).removed.name).toBe('Store');
    expect(body(await call('list_live_sites')).count).toBe(0);
  });
});
