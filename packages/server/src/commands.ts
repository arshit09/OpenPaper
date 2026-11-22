import {
  collectImageUrls,
  collectMediaUrls,
  commandLabel,
  isUndoable,
  runCommand,
  type Box,
  type CommandContext,
  type CommandResult,
  type EditorCommand,
  type HtmlSource,
} from '@openpaper/core';
import type { AssetResolver } from './assets.ts';
import type { ActorRef, LiveDocument } from './hub.ts';

/** Images and media in HTML, downloaded and stored before the transaction that uses them. */
export async function resolveHtmlAssets(assets: AssetResolver, html: string): Promise<Omit<HtmlSource, 'html'>> {
  const [images, media] = await Promise.all([assets.resolveAll(collectImageUrls(html)), assets.resolveAll(collectMediaUrls(html), 'motion')]);
  return {
    resolveImage: (u) => (images.has(u) ? images.get(u) : undefined),
    resolveMedia: (u) => (media.has(u) ? media.get(u) : undefined),
  };
}

/** Execute a command from the editor UI. */
export async function executeCommand<C extends EditorCommand>(
  live: LiveDocument,
  actor: ActorRef,
  cmd: C,
  services: { assets: AssetResolver; userName: string; viewportFor?: (fileId: string, pageId: string) => Box | null }
): Promise<CommandResult<C>> {
  const ctx: CommandContext = {
    userName: services.userName,
    viewportFor: (pageId) => services.viewportFor?.(live.id, pageId) ?? null,
    ...(cmd.type === 'insertHtml' ? { html: await resolveHtmlAssets(services.assets, cmd.html) } : {}),
  };
  return live.transact(actor, commandLabel(cmd), (tx) => runCommand(tx, cmd, ctx), { undoable: isUndoable(cmd) });
}
