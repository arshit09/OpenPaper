import type { FigmaSettings } from './figma.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { userInfo } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  generateJsx,
  OpError,
  PROTOCOL_VERSION,
  readerOf,
  type ClientMessage,
  type EditorCommand,
  type OpenFileResult,
  type ResourceInfo,
  type SiteInfo,
  type SpeechStatus,
  type DesignSystem,
  type ViewState,
  type AgentTarget,
  type VcsTrackPlan,
  type AgentConnectResult,
  type AgentHarnessInfo,
  type AgentRunner,
  HARNESS_RUNNERS,
  MCP_PATH,
  WS_PATH,
} from '@openpaper/core';
import type { AgentService } from './agent/agent.ts';
import type { SpeechService } from './speech/service.ts';
import type { ThumbnailService } from './thumbnails.ts';
import type { VcsService } from './vcs/service.ts';
import type { ViewMemory } from './view-memory.ts';
import { detectFolderForUrl, inspectFolder, pickFile, pickFolder } from './sites/folders.ts';
import type { SiteProxies } from './sites/proxy.ts';
import { normalizeSiteUrl, type SiteRecord, type SiteStore } from './sites/store.ts';
import type { AgentSettings, Effort, Runner } from './agent/settings.ts';
import { executeCommand } from './commands.ts';
import { DESIGN_DOCUMENTS } from './design-systems.ts';
import { HARNESSES, harnessStatus, installHarness, uninstallHarness } from './harness.ts';
import type { ActorRef } from './hub.ts';
import type { OriginPolicy } from './security.ts';
import type { ToolEnv } from './tools/context.ts';
import type { EditorConnection } from './views.ts';
import { VERSION } from './version.ts';

export interface SyncOptions {
  env: ToolEnv;
  policy: OriginPolicy;
  mcpLaunch: () => { command: string; args: string[] };
  agents: AgentService;
  agentSettings: AgentSettings;
  figmaSettings?: FigmaSettings;
  /** Local speech-to-text behind the mic buttons (unset: voice input unavailable). */
  speech?: SpeechService;
  /** The user's own running sites, framed through per-site proxies (unset: no live sites). */
  sites?: { store: SiteStore; proxies: SiteProxies };
  /** Canvas previews on the home screen's file cards (unset: cards show an icon). */
  thumbnails?: ThumbnailService;
  /** Version control: designs kept as folders in Git repositories (unset: not available). */
  vcs?: VcsService;
  /** Where the user left each file, so opening it continues there (unset: files open fitted). */
  viewMemory?: ViewMemory;
}

/** A site as the editor sees it (the proxy port is server bookkeeping). */
function siteInfo({ proxyPort: _port, ...site }: SiteRecord): SiteInfo {
  return site;
}

/** Whether anything answers at a URL (any HTTP status counts). */
async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

const NO_SPEECH: SpeechStatus = { engine: 'Voice input', state: 'unavailable', sizeBytes: 0, downloadedBytes: 0, error: 'Voice input is not set up on this server.' };

/** 16-bit little-endian PCM (base64) → samples in [-1, 1]. */
function decodePcm16(base64: string): Float32Array {
  const bytes = Buffer.from(base64, 'base64');
  const samples = new Float32Array(bytes.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  return samples;
}

function localUserName(): string {
  try {
    const name = userInfo().username;
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'You';
  } catch {
    return 'You';
  }
}

/** WebSocket endpoint for editors: commands in, patches/presence/activity out. */
export function createSyncServer({ env, policy, mcpLaunch, agents, agentSettings, figmaSettings, speech, sites, thumbnails, vcs, viewMemory }: SyncOptions) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  const userName = localUserName();

  const resources = (): ResourceInfo[] => {
    const open = new Set(env.views.openFileIds());
    const active = env.views.activeFileId();
    return env.store.list().map((r) => ({
      ...r,
      open: open.has(r.id),
      active: r.id === active,
      ...(env.designSystems.has(r.id) ? { designSystem: true } : {}),
      ...(r.type === 'file' ? { thumbnail: thumbnails?.thumbnailFor(r.id) } : {}),
    }));
  };

  env.hub.on('commit', (e) => {
    env.views.broadcast(e.fileId, { t: 'patch', fileId: e.fileId, version: e.version, patch: e.patch, actor: e.actor, label: e.label, kind: e.kind });
    if (e.patch.meta?.name !== undefined) env.resourcesChanged();
  });

  const userActor = (conn: EditorConnection): ActorRef => ({ kind: 'user', id: conn.clientId, name: userName });

  const versionControl = (): VcsService => {
    if (!vcs) throw new Error('Version control isn’t available on this server.');
    return vcs;
  };
  /** Other editors showing the file catch up after a commit, push, pull or branch switch. */
  const vcsChanged = <T>(fileId: string, result: T): T => {
    env.views.broadcast(fileId, { t: 'vcs', fileId });
    return result;
  };

  /** Every connectable agent, whether OpenPaper is in its config, and whether OpenPaper can also run it. */
  const agentHarnesses = async (): Promise<AgentHarnessInfo[]> =>
    (await harnessStatus(mcpLaunch())).map((h) => ({ ...h, runner: HARNESS_RUNNERS[h.id] ?? null }));

  /**
   * Connect (or disconnect) an agent, then keep the built-in agent on one that's connected: connecting one
   * OpenPaper can run picks it when what answers now isn't connected, and disconnecting the one that answers
   * moves to another connected one (or the API key). Antigravity's run permission comes and goes with it.
   */
  async function connectAgent(id: string, connect: boolean): Promise<AgentConnectResult> {
    const result = connect ? await installHarness(id, mcpLaunch()) : await uninstallHarness(id, mcpLaunch());
    const runner = HARNESS_RUNNERS[id];
    if (result.ok && runner === 'agy') {
      const agy = (await agentSettings.info()).agy;
      if (connect && agy && !agy.allowed) await agentSettings.allowAgy();
      if (!connect) await agentSettings.disallowAgy();
    }
    const harnesses = await agentHarnesses();
    if (result.ok && runner) {
      const info = await agentSettings.info();
      const isConnected = (r: AgentRunner) => (r === 'api' ? info.keySource !== null : harnesses.some((h) => h.runner === r && h.connected));
      if (connect && !isConnected(info.runner)) await agentSettings.update({ runner });
      else if (!connect && info.runner === runner) {
        const next = harnesses.find((h) => h.connected && h.runner)?.runner ?? (info.keySource ? 'api' : null);
        if (next) await agentSettings.update({ runner: next });
      }
    }
    const { harness: _id, ...change } = result;
    return { ...change, harnesses, config: await agentSettings.info() };
  }

  async function handleRequest(conn: EditorConnection, method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'resources.list':
        // Someone is looking at the file list: fill in missing or outdated previews in the background.
        thumbnails?.backfill();
        return resources();
      case 'file.create': {
        const doc = await env.store.create({ name: params?.name, parentId: params?.parentId ?? null });
        env.hub.adopt(doc);
        await env.designSystems.start(doc.id);
        env.resourcesChanged();
        return { fileId: doc.id };
      }
      case 'file.open': {
        const live = await env.hub.get(String(params.fileId));
        conn.subscriptions.add(live.id);
        const view = viewMemory?.get(live.id);
        const result: OpenFileResult = {
          doc: live.doc,
          version: live.version,
          agents: env.presence.presenceFor(live.id),
          activity: env.presence.activityFor(live.id),
          ...(view ? { view } : {}),
        };
        return result;
      }
      case 'file.close':
        conn.subscriptions.delete(String(params.fileId));
        return null;
      case 'file.command': {
        const live = await env.hub.get(String(params.fileId));
        try {
          return await executeCommand(live, userActor(conn), params.command as EditorCommand, {
            assets: env.assets,
            userName,
            viewportFor: (fileId, pageId) => env.views.viewportFor(fileId, pageId),
          });
        } catch (error) {
          if (error instanceof OpError) throw new Error(error.message);
          throw error;
        }
      }
      case 'file.undo':
        return (await env.hub.get(String(params.fileId))).undo(userActor(conn));
      case 'file.redo':
        return (await env.hub.get(String(params.fileId))).redo(userActor(conn));
      case 'file.undoAgent': {
        // Undo the last change an agent made (by MCP session id).
        const live = await env.hub.get(String(params.fileId));
        return live.undo({ kind: 'agent', id: String(params.sessionId), name: 'agent' });
      }
      case 'view.update': {
        const view = params as ViewState;
        const before = conn.view;
        conn.view = { ...view, selection: Array.isArray(view.selection) ? view.selection.slice(0, 1000) : [] };
        if (typeof view.fileId === 'string' && typeof view.pageId === 'string') {
          thumbnails?.viewing(view.fileId, view.pageId);
          const doc = env.hub.peek(view.fileId)?.doc;
          if (env.store.has(view.fileId) && (!doc || doc.pages[view.pageId])) {
            viewMemory?.record(conn.view, doc ? (pageId) => !!doc.pages[pageId] : undefined);
          }
        }
        // Leaving a file (for home, a site or another file) or switching away from the window
        // catches its preview up in the background.
        if (before.fileId && (before.fileId !== view.fileId || (before.focused && !view.focused))) thumbnails?.left(before.fileId);
        if (view.focused) conn.lastActiveAt = Date.now();
        return null;
      }
      case 'resource.rename': {
        await env.hub.rename(userActor(conn), String(params.resourceId), String(params.name ?? ''));
        env.resourcesChanged();
        return null;
      }
      case 'resource.move': {
        const { moved } = await env.store.moveResources([String(params.resourceId)], params.parentId ?? null);
        if (moved.length) env.resourcesChanged();
        return null;
      }
      case 'resource.delete': {
        const id = String(params.resourceId);
        // Its folder and repository stay where they are.
        if (vcs?.isTracked(id)) await vcs.untrack(id);
        if (env.hub.isOpen(id)) await env.hub.close(id);
        await env.store.delete(id);
        await env.designSystems.forget(id);
        await thumbnails?.removed(id);
        viewMemory?.forget(id);
        agents.forget(id);
        env.presence.forgetFile(id);
        env.render.invalidate(id);
        env.resourcesChanged();
        return null;
      }
      case 'folder.create': {
        const entry = await env.store.createFolder(String(params.name ?? 'New folder'), params.parentId ?? null);
        env.resourcesChanged();
        return entry;
      }
      case 'resource.unarchive': {
        await env.store.unarchive([String(params.resourceId)]);
        env.resourcesChanged();
        return null;
      }
      // ---- design systems, set on a file or a folder ----
      case 'designSystem.get':
        return env.designSystems.info(String(params.resourceId));
      case 'designSystem.set': {
        const id = String(params.resourceId);
        const { text, link, ownOnly } = params.system as DesignSystem;
        await env.designSystems.set(id, { text: String(text ?? ''), link: link ?? null, ownOnly: !!ownOnly });
        // The files whose tokens it changed.
        const updated = params.updateTokens ? await env.designSystems.applyTokens(id, userActor(conn)) : [];
        env.resourcesChanged();
        return { updated: updated.map((f) => f.fileId) };
      }
      case 'designSystem.applyTokens':
        return { updated: (await env.designSystems.applyTokens(String(params.resourceId), userActor(conn))).map((f) => f.fileId) };
      case 'designSystem.pickDocument':
        return pickFile({ title: 'Choose a design system file', kind: 'Design systems', extensions: DESIGN_DOCUMENTS });
      case 'mcp.info':
        return {
          url: `${env.baseUrl()}${MCP_PATH}`,
          launch: mcpLaunch(),
          harnesses: Object.entries(HARNESSES).map(([id, fn]) => ({ id, label: fn('', mcpLaunch()).label })),
        };
      case 'harness.list':
        return agentHarnesses();
      case 'harness.install':
      case 'harness.uninstall':
        return connectAgent(String(params?.harness), method === 'harness.install');
      case 'jsx': {
        const live = await env.hub.get(String(params.fileId));
        const format = params.format === 'inline-styles' ? 'inline-styles' : 'tailwind';
        return generateJsx(readerOf(live.doc), String(params.nodeId), {
          format,
          includeNodeIds: !!params.includeNodeIds,
          includeRootPositioning: false,
          canonicalize: format === 'tailwind' ? await env.tailwind.canonicalizerFor(live.doc.tokens) : undefined,
        });
      }
      case 'export.render': {
        const live = await env.hub.get(String(params.fileId));
        const nodeId = String(params.nodeId);
        const format = String(params.format) as 'png' | 'jpg' | 'webp' | 'pdf' | 'svg';
        if (format === 'pdf') return { mimeType: 'application/pdf', data: (await env.render.exportPdf(live.doc, nodeId)).toString('base64') };
        if (format === 'svg') {
          const node = live.doc.nodes[nodeId];
          if (node?.component !== 'SVG' || !node.svg) throw new Error('SVG export works for vector layers only. Try PNG.');
          return { mimeType: 'image/svg+xml', data: Buffer.from(node.svg).toString('base64') };
        }
        const data = await env.render.exportRaster(live.doc, nodeId, format, Number(params.scale) || 1);
        return { mimeType: format === 'jpg' ? 'image/jpeg' : `image/${format}`, data: data.toString('base64') };
      }
      case 'fonts.css':
        return env.fonts.cssUrls((params?.families as string[]) ?? []);
      case 'fonts.list':
        return env.fonts.googleFamilies();
      case 'images.models':
        return env.images.models();
      // ---- built-in design agent ----
      case 'agent.config.get':
        return agentSettings.info({ fresh: params?.fresh === true });
      case 'agent.config.set':
        await agentSettings.update({
          ...(params?.runner ? { runner: String(params.runner) as Runner } : {}),
          ...(params?.via === 'mcp' || params?.via === 'cli' ? { via: params.via as 'mcp' | 'cli' } : {}),
          ...(params?.apiKey !== undefined ? { apiKey: params.apiKey as string | null } : {}),
          // "" picks the runner's own default model (Codex, agy).
          ...(typeof params?.model === 'string' ? { model: params.model } : {}),
          ...(params?.effort ? { effort: String(params.effort) as Effort } : {}),
        });
        return agentSettings.info();
      case 'agent.agy.allow':
        await agentSettings.allowAgy();
        return agentSettings.info();
      case 'figma.config.get':
        return figmaSettings?.info() ?? { tokenSource: null };
      case 'figma.config.set':
        await figmaSettings?.setToken(params?.token === null ? null : String(params?.token ?? ''));
        return figmaSettings?.info() ?? { tokenSource: null };
      case 'agent.history': {
        const chat = agents.chat(String(params.fileId));
        return { items: chat.items, running: chat.running, usage: chat.usage };
      }
      case 'agent.send': {
        // The chat key is a file id, or `site:<id>` for a live site.
        const key = String(params.fileId);
        if (key.startsWith('site:')) {
          if (!sites?.store.get(key.slice('site:'.length))) throw new Error('This site no longer exists.');
        } else await env.hub.get(key);
        const chat = agents.chat(key);
        if (chat.running) throw new Error('The agent is already working on this.');
        const target = params.target && typeof params.target === 'object' ? (params.target as AgentTarget) : undefined;
        const page = typeof params.page === 'string' ? params.page.slice(0, 2000) : undefined;
        void chat.send(String(params.text ?? '').slice(0, 20_000), { target, page });
        return null;
      }
      case 'agent.stop':
        agents.chat(String(params.fileId)).stop();
        return null;
      // ---- live sites (the user's own dev server, framed through a proxy) ----
      case 'sites.list':
        return sites ? sites.store.list().map(siteInfo) : [];
      case 'sites.create': {
        if (!sites) throw new Error('Live sites are not available on this server.');
        return siteInfo(await sites.store.create({ url: String(params.url ?? ''), folder: String(params.folder ?? '') }));
      }
      case 'sites.update': {
        if (!sites) throw new Error('Live sites are not available on this server.');
        const patch = {
          ...(typeof params.url === 'string' ? { url: params.url } : {}),
          ...(typeof params.folder === 'string' ? { folder: params.folder } : {}),
          ...(typeof params.name === 'string' ? { name: params.name } : {}),
        };
        return siteInfo(await sites.store.update(String(params.id), patch));
      }
      case 'sites.delete':
        await env.sites?.remove(String(params.id));
        return null;
      case 'sites.open': {
        const id = String(params.id);
        const site = sites?.store.get(id);
        if (!sites || !site) throw new Error('This site no longer exists.');
        const { proxyUrl } = await sites.proxies.start(site);
        conn.subscriptions.add(`site:${id}`);
        const opened = await sites.store.update(id, { lastOpenedAt: new Date().toISOString() });
        return { site: siteInfo(opened), proxyUrl };
      }
      case 'sites.close':
        conn.subscriptions.delete(`site:${String(params.id)}`);
        return null;
      case 'sites.pickFolder':
        return pickFolder({ initial: typeof params?.start === 'string' && params.start ? params.start : undefined });
      case 'sites.inspectFolder':
        return inspectFolder(String(params.path ?? ''));
      // Is the dev server up? / Which folder does it run from? (Separate: finding the folder can take seconds.)
      case 'sites.probe':
      case 'sites.detect': {
        let url: string;
        try {
          url = normalizeSiteUrl(String(params.url ?? ''));
        } catch {
          return method === 'sites.probe' ? { reachable: false } : { folder: null };
        }
        return method === 'sites.probe' ? { reachable: await reachable(url) } : { folder: await detectFolderForUrl(url).catch(() => null) };
      }
      // ---- voice input (transcribed on this machine) ----
      case 'speech.status':
        return speech?.status() ?? NO_SPEECH;
      case 'speech.install':
        if (!speech) throw new Error(NO_SPEECH.error);
        // Progress and failures arrive as `speech` pushes.
        void speech.install().catch(() => {});
        return speech.status();
      case 'speech.preload':
        void speech?.preload();
        return null;
      case 'speech.transcribe': {
        if (!speech) throw new Error(NO_SPEECH.error);
        const { text } = await speech.transcribe(decodePcm16(String(params.audio ?? '')), Number(params.sampleRate) || 16_000);
        return { text };
      }
      case 'agent.reset':
        agents.chat(String(params.fileId)).reset();
        return null;
      // ---- version control: a design kept as a folder in a Git repository ----
      case 'vcs.setup':
        return versionControl().setup(!!params?.fresh);
      case 'vcs.repos':
        return versionControl().github.repos(String(params.account));
      case 'vcs.tree':
        return versionControl().github.tree(String(params.account), String(params.fullName), String(params.branch));
      case 'vcs.inspect':
        return versionControl().inspectLocal(
          String(params.path ?? ''),
          typeof params.fullName === 'string' ? params.fullName : undefined,
          typeof params.fileId === 'string' ? params.fileId : undefined
        );
      case 'vcs.projects':
        return versionControl().projects(typeof params?.also === 'string' && params.also ? params.also : undefined);
      case 'vcs.pickFolder':
        return pickFolder({ title: String(params?.title ?? 'Choose a folder'), initial: typeof params?.start === 'string' && params.start ? params.start : undefined });
      case 'vcs.openFolder': {
        const fileId = await versionControl().openFolder(String(params.path ?? ''));
        env.resourcesChanged();
        return { fileId };
      }
      case 'vcs.track': {
        const fileId = String(params.fileId);
        return vcsChanged(fileId, await versionControl().track(fileId, params.plan as VcsTrackPlan));
      }
      case 'vcs.untrack': {
        const fileId = String(params.fileId);
        await versionControl().untrack(fileId);
        return vcsChanged(fileId, null);
      }
      case 'vcs.status':
        return versionControl().status(String(params.fileId));
      case 'vcs.reveal':
        await versionControl().reveal(String(params.fileId));
        return null;
      case 'vcs.fetch':
        return versionControl().fetch(String(params.fileId), !!params.force);
      case 'vcs.log':
        return versionControl().log(String(params.fileId), Number(params.skip) || 0);
      case 'vcs.branches':
        return versionControl().branches(String(params.fileId));
      case 'vcs.snapshot':
        return versionControl().snapshot(String(params.fileId), String(params.commit ?? ''));
      case 'vcs.commit': {
        const fileId = String(params.fileId);
        return vcsChanged(fileId, await versionControl().commit(fileId, String(params.message ?? ''), params.push !== false));
      }
      case 'vcs.push': {
        const fileId = String(params.fileId);
        return vcsChanged(fileId, await versionControl().push(fileId));
      }
      case 'vcs.pull': {
        const fileId = String(params.fileId);
        return vcsChanged(fileId, await versionControl().pull(fileId));
      }
      case 'vcs.switch': {
        const fileId = String(params.fileId);
        return vcsChanged(fileId, await versionControl().switchBranch(fileId, String(params.name ?? ''), !!params.create));
      }
      case 'vcs.restore': {
        // `discard`: back to the last commit, comments included.
        const fileId = String(params.fileId);
        const discard = !!params.discard;
        const restored = await versionControl().restore(fileId, discard ? 'HEAD' : String(params.commit ?? ''), userActor(conn), discard ? { comments: true, label: 'Discard changes' } : {});
        return vcsChanged(fileId, restored);
      }
      default:
        throw new Error(`Unknown method "${method}"`);
    }
  }

  function attach(ws: WebSocket) {
    let conn: EditorConnection | null = null;
    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        return;
      }
      if (msg.t === 'hello') {
        const clientId = msg.clientId && /^[\w-]{8,64}$/.test(msg.clientId) && !env.views.conns.has(msg.clientId) ? msg.clientId : randomUUID();
        conn = {
          clientId,
          ws,
          view: { fileId: null, pageId: null, selection: [], focused: false },
          subscriptions: new Set(),
          lastActiveAt: Date.now(),
          pendingRpc: new Map(),
        };
        env.views.add(conn);
        env.views.send(conn, { t: 'welcome', clientId, serverVersion: VERSION, protocol: PROTOCOL_VERSION, mcpUrl: `${env.baseUrl()}${MCP_PATH}` });
        return;
      }
      if (!conn) return;
      if (msg.t === 'rpc-res') {
        env.views.resolveRpc(conn, msg.id, msg.result, msg.error);
        return;
      }
      if (msg.t === 'req') {
        const c = conn;
        handleRequest(c, msg.method, msg.params)
          .then((result) => env.views.send(c, { t: 'res', id: msg.id, result }))
          .catch((error: unknown) => env.views.send(c, { t: 'res', id: msg.id, error: error instanceof Error ? error.message : String(error) }));
      }
    });
    ws.on('close', () => {
      if (!conn) return;
      env.views.remove(conn.clientId);
      // A tab closed on a file counts as leaving it.
      if (conn.view.fileId) thumbnails?.left(conn.view.fileId);
    });
    ws.on('error', () => ws.close());
  }

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== WS_PATH || !policy.sameOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => attach(ws));
    },
    broadcastResources() {
      env.views.broadcast(null, { t: 'resources', resources: resources() });
    },
    close() {
      for (const client of wss.clients) client.close();
      wss.close();
    },
  };
}
