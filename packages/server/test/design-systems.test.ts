import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DesignSystem, DesignSystemInfo } from '@openpaper/core';
import { DesignSystems } from '../src/design-systems.ts';
import { resolvePaths } from '../src/paths.ts';
import { startServer, type RunningServer } from '../src/server.ts';

let server: RunningServer;
let client: Client;
let editor: WebSocket;
let home: string;

/** The JSON body of a tool's result, or its error text. */
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text?: string }>; isError?: boolean };
  const text = result.content.at(-1)!.text!;
  return result.isError ? { error: text } : JSON.parse(text);
}

let nextId = 1;
/** A request as the editor makes it. */
function request<T>(method: string, params: unknown): Promise<T> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const onMessage = (raw: unknown) => {
      const m = JSON.parse(String(raw)) as { t: string; id?: number; result?: T; error?: string };
      if (m.t !== 'res' || m.id !== id) return;
      editor.off('message', onMessage);
      if (m.error) reject(new Error(m.error));
      else resolve(m.result as T);
    };
    editor.on('message', onMessage);
    editor.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}

const setSystem = (resourceId: string, system: DesignSystem, updateTokens = false) => request<{ updated: string[] }>('designSystem.set', { resourceId, system, updateTokens });
const tokensOf = async (fileId: string) => ((await call('get_tokens', { fileId })).tokens as Array<{ name: string; value: string }>).map((t) => `${t.name}: ${t.value}`);

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'openpaper-ds-'));
  const port = 35000 + Math.floor(Math.random() * 2000);
  server = await startServer({ paths: { ...resolvePaths(home), exports: join(home, 'exports') }, port });
  client = new Client({ name: 'vitest', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
  editor = new WebSocket(`${server.url.replace('http', 'ws')}/ws`, { headers: { origin: server.url } });
  await new Promise((resolve) => editor.once('open', resolve));
  editor.send(JSON.stringify({ t: 'hello', protocol: 1 }));
});

afterAll(async () => {
  editor?.close();
  await client?.close().catch(() => {});
  await server?.close();
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

describe('design systems', () => {
  let folderId = '';
  let fileId = '';

  beforeEach(async () => {
    folderId = (await call('create_folder', { name: 'Brand' })).folderId;
    fileId = (await call('create_file', { name: 'Landing', parentId: folderId })).fileId;
  });

  it('gives every file in a folder its guidelines and tokens', async () => {
    const before = await call('get_basic_info', { fileId });
    expect(before.designSystem).toBeUndefined();

    const set = await call('set_design_system', { resourceId: folderId, text: 'Buttons are pills.\n--color-primary: #ff5500;' });
    expect(set.sources).toMatchObject([{ setOn: { id: folderId, type: 'folder' }, kind: 'text', text: expect.stringContaining('pills'), tokenCount: 1 }]);

    const info = await call('get_basic_info', { fileId });
    expect(info.designSystem).toMatchObject({ from: ['folder "Brand"'], tokenCount: 1, tokensMissingFromFile: 1 });
    expect((await call('open_file', { fileId })).designSystem).toEqual(info.designSystem);

    // A file made after it starts with the tokens, and one in a folder inside follows it too.
    const inner = (await call('create_folder', { name: 'Ads', parentId: folderId })).folderId;
    const ad = (await call('create_file', { name: 'Ad', parentId: inner })).fileId;
    expect(await tokensOf(ad)).toEqual(['--color-primary: #ff5500']);

    // The one that was there gets them when asked.
    expect(await tokensOf(fileId)).toEqual([]);
    expect(await call('apply_design_tokens', { resourceId: folderId })).toMatchObject({ count: 1, files: [{ fileId, added: ['--color-primary'], updated: [] }] });
    expect(await tokensOf(fileId)).toEqual(['--color-primary: #ff5500']);
    await call('undo', { fileId });
    expect(await tokensOf(fileId)).toEqual([]);
  });

  it("lets a file's own design system add to the folder's, win over it, or stand alone", async () => {
    await call('set_design_system', { resourceId: folderId, text: '--color-primary: #ff5500; --radius-md: 8px;' });
    const own = await call('set_design_system', { resourceId: fileId, text: '--color-primary: #0055ff;' });
    expect(own.sources.map((s: any) => s.setOn.type)).toEqual(['folder', 'file']);
    expect(own.tokens.map((t: any) => `${t.name}: ${t.value}`)).toEqual(['--color-primary: #0055ff', '--radius-md: 8px']);

    const alone = await call('set_design_system', { resourceId: fileId, followFolders: false });
    expect(alone.followsFolders).toBe(false);
    expect(alone.tokens.map((t: any) => t.name)).toEqual(['--color-primary']);

    const info = await request<DesignSystemInfo>('designSystem.get', { resourceId: fileId });
    expect(info).toMatchObject({ inherits: { id: folderId, name: 'Brand' }, own: { ownOnly: true }, drift: { missing: ['--color-primary'], different: [] } });
  });

  it('follows a linked OpenPaper file, and survives losing it', async () => {
    const master = (await call('create_file', { name: 'Master' })).fileId;
    await call('create_tokens', { fileId: master, tokens: [{ type: 'color', name: '--color-ink', value: '#111111' }] });
    await call('set_design_system', { resourceId: master, text: 'Set in Inter.' });
    const linked = await call('set_design_system', { resourceId: folderId, linkedFileId: master });
    expect(linked.sources.map((s: any) => [s.kind, s.name])).toEqual([['text', 'Master'], ['file', 'Master']]);
    expect(linked.tokens).toEqual([{ name: '--color-ink', type: 'color', value: '#111111' }]);

    // A circle ends where it began.
    await call('set_design_system', { resourceId: master, linkedFileId: fileId });
    expect((await call('get_design_system', { resourceId: fileId })).sources.length).toBeGreaterThan(0);
    expect((await call('set_design_system', { resourceId: fileId, linkedFileId: fileId })).error).toContain("can't be linked to itself");

    await request('resource.delete', { resourceId: master });
    const after = await call('get_design_system', { resourceId: folderId });
    expect(after.sources).toMatchObject([{ kind: 'file', error: 'The linked file was deleted.' }]);
    expect(after.tokens).toEqual([]);
  });

  it('counts for a file the user moves into the folder, and no longer when it moves out', async () => {
    await setSystem(folderId, { text: 'Buttons are pills. --color-primary: #ff5500;' });
    const old = (await call('create_file', { name: 'Old' })).fileId;
    const parentOf = async () => (await call('list_resources', { limit: 200 })).resources.find((r: any) => r.id === old).parentId;
    const follows = async () => (await call('get_design_system', { resourceId: old })).sources.map((s: any) => s.setOn.id);

    await request('resource.move', { resourceId: old, parentId: folderId });
    expect(await parentOf()).toBe(folderId);
    expect(await follows()).toEqual([folderId]);
    // It keeps its look until the tokens are asked for.
    expect(await tokensOf(old)).toEqual([]);
    expect((await request<DesignSystemInfo>('designSystem.get', { resourceId: old })).drift.missing).toEqual(['--color-primary']);
    expect(await request('designSystem.applyTokens', { resourceId: old })).toEqual({ updated: [old] });

    await request('resource.move', { resourceId: old, parentId: null });
    expect(await parentOf()).toBeFalsy();
    expect(await follows()).toEqual([]);

    await expect(request('resource.move', { resourceId: folderId, parentId: folderId })).rejects.toThrow("can't move into itself");
    await expect(request('resource.move', { resourceId: old, parentId: 'nope' })).rejects.toThrow('Folder not found');
  });

  it('follows a linked document as it changes', async () => {
    const path = join(home, 'DESIGN.md');
    await writeFile(path, '# Voice\nWarm.\n\n--color-primary: #ff5500;');
    expect(await setSystem(folderId, { text: '', link: { kind: 'document', path } }, true)).toEqual({ updated: [fileId] });
    expect(await tokensOf(fileId)).toEqual(['--color-primary: #ff5500']);

    await writeFile(path, '# Voice\nCrisp.\n\n--color-primary: #00aa55;');
    const changed = await call('get_design_system', { resourceId: fileId });
    expect(changed.sources[0]).toMatchObject({ kind: 'document', name: 'DESIGN.md', text: expect.stringContaining('Crisp') });
    expect(changed.tokensDifferentInFile).toEqual(['--color-primary']);

    // Gone: said so, and the text beside the link can still be changed.
    await rm(path);
    await setSystem(folderId, { text: 'Still here.', link: { kind: 'document', path } });
    const gone = await call('get_design_system', { resourceId: fileId });
    expect(gone.sources.map((s: any) => s.error ?? s.text)).toEqual([expect.stringContaining("isn't there any more"), 'Still here.']);
  });

  it('gives agents only the tokens of a linked JSON file, and links no other kinds of file', async () => {
    const json = join(home, 'tokens.json');
    await writeFile(json, JSON.stringify({ color: { ink: '#111111' }, apiKey: 'sk-secret' }));
    await setSystem(fileId, { text: '', link: { kind: 'document', path: json } });
    const system = await call('get_design_system', { resourceId: fileId });
    expect(system.tokens.map((t: any) => t.name)).toEqual(['--color-ink']);
    expect(JSON.stringify(system)).not.toContain('sk-secret');

    await writeFile(join(home, '.env.txt.exe'), 'x');
    await expect(setSystem(fileId, { text: '', link: { kind: 'document', path: join(home, '.env.txt.exe') } })).rejects.toThrow("can't be a design system");
    await expect(setSystem(fileId, { text: 'x'.repeat(100_001) })).rejects.toThrow('100,000 characters');
    // Agents can't link a document themselves.
    expect((await call('set_design_system', { resourceId: fileId, linkedPath: json })).error).toContain('Nothing to change');
  });

  it('keeps design systems across restarts, copies them with a file and forgets deleted files', async () => {
    await call('set_design_system', { resourceId: fileId, text: 'Quiet. --color-ink: #111111;' });
    const copy = (await call('create_file', { cloneFileId: fileId })).fileId;
    expect((await call('get_design_system', { resourceId: copy })).sources[0].text).toContain('Quiet');
    // A copy looks like the original: its tokens are left as they were.
    expect(await tokensOf(copy)).toEqual([]);

    const path = join(home, 'design-systems.json');
    const reopened = new DesignSystems(path, server.env.hub, server.env.store);
    await reopened.init();
    expect(reopened.has(fileId)).toBe(true);

    await request('resource.delete', { resourceId: fileId });
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')).systems)).not.toContain(fileId);

    await call('set_design_system', { resourceId: copy, text: '' });
    expect((await call('get_design_system', { resourceId: copy })).sources).toEqual([]);
    expect((await call('get_design_system', { resourceId: 'nope' })).error).toContain('Resource not found');
  });
});
