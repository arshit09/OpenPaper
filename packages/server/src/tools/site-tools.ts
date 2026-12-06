import { editorHash } from '@openpaper/core';
import { z } from 'zod';
import { detectFolderForUrl } from '../sites/folders.ts';
import type { SiteRecord } from '../sites/store.ts';
import type { SiteControl } from './context.ts';
import { type Call, defineTool, ToolError } from './tool.ts';

/**
 * Live sites: the user's own running web apps (dev servers), framed in OpenPaper so they can point at
 * elements and have the built-in agent change the code. Each is a URL plus the project folder its code is in.
 */

function sitesOf(call: Call): SiteControl {
  if (!call.env.sites) throw new ToolError('Live sites aren’t available on this server.');
  return call.env.sites;
}

function describeSite(call: Call, s: SiteRecord) {
  return {
    siteId: s.id,
    name: s.name,
    url: s.url,
    folder: s.folder,
    ...(s.lastOpenedAt ? { lastOpenedAt: s.lastOpenedAt } : {}),
    editorUrl: `${call.env.baseUrl()}/${editorHash({ name: 'site', siteId: s.id })}`,
  };
}

/** A store error (a bad URL, a missing folder) as the agent's to fix. */
async function siteCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

export const listLiveSites = defineTool({
  name: 'list_live_sites',
  scope: 'app',
  annotations: { readOnlyHint: true },
  description:
    "OpenPaper extension. List the live sites in OpenPaper: the user's own running web apps (dev servers) that they open in OpenPaper to point at elements and have its built-in agent change the code. Each has the URL it runs at, the project folder its code is in, and the editor URL that opens it. Most recently opened first.",
  input: z.object({}),
  async run(call) {
    const sites = sitesOf(call).store.list();
    return { data: { sites: sites.map((s) => describeSite(call, s)), count: sites.length } };
  },
});

export const addLiveSite = defineTool({
  name: 'add_live_site',
  scope: 'app',
  annotations: { destructiveHint: false },
  description:
    "OpenPaper extension. Add a live site: a web app the user runs locally (its dev server URL) and the project folder its code is in. It then appears on OpenPaper's home screen; the user opens it from there or with the returned editorUrl. The dev server doesn't need to be running yet. Adding the same URL and folder again returns the existing site.",
  input: z.object({
    url: z.string().min(1).describe('Where the site runs, e.g. "http://localhost:5173".'),
    folder: z.string().optional().describe("Absolute path of the project folder. Omit it to find the folder the running dev server was started from."),
    name: z.string().optional().describe("Display name. Defaults to the project's package.json name or the folder's name."),
  }),
  async run(call) {
    const sites = sitesOf(call);
    let folder = call.args.folder;
    if (!folder) {
      folder = (await detectFolderForUrl(call.args.url).catch(() => null)) ?? undefined;
      if (!folder) throw new ToolError(`Couldn't tell which folder the site at ${call.args.url} runs from (is its dev server running?). Pass folder.`);
    }
    const site = await siteCall(() => sites.store.create({ url: call.args.url, folder: folder!, name: call.args.name }));
    call.env.resourcesChanged();
    return { data: describeSite(call, site) };
  },
});

export const updateLiveSite = defineTool({
  name: 'update_live_site',
  scope: 'app',
  annotations: { destructiveHint: true },
  description: "OpenPaper extension. Change a live site's URL, project folder or name. Pass only what changes.",
  input: z.object({
    siteId: z.string().min(1).describe('The site, from list_live_sites.'),
    url: z.string().optional().describe('New URL.'),
    folder: z.string().optional().describe('New project folder (absolute path).'),
    name: z.string().optional().describe('New display name.'),
  }),
  async run(call) {
    const { siteId, url, folder, name } = call.args;
    if (url === undefined && folder === undefined && name === undefined) throw new ToolError('Nothing to change: pass url, folder or name.');
    const site = await siteCall(() =>
      sitesOf(call).store.update(siteId, { ...(url !== undefined ? { url } : {}), ...(folder !== undefined ? { folder } : {}), ...(name !== undefined ? { name } : {}) })
    );
    call.env.resourcesChanged();
    return { data: describeSite(call, site) };
  },
});

export const removeLiveSite = defineTool({
  name: 'remove_live_site',
  scope: 'app',
  annotations: { destructiveHint: true },
  description: "OpenPaper extension. Take a live site out of OpenPaper, with the built-in agent's chat about it. The project folder, its files and the dev server are left as they are.",
  input: z.object({
    siteId: z.string().min(1).describe('The site, from list_live_sites.'),
  }),
  async run(call) {
    const sites = sitesOf(call);
    const site = sites.store.get(call.args.siteId);
    if (!site) throw new ToolError(`Site not found: "${call.args.siteId}". Use list_live_sites to find sites.`);
    await sites.remove(site.id);
    call.env.resourcesChanged();
    return { data: { removed: { siteId: site.id, name: site.name } } };
  },
});
