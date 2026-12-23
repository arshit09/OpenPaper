import { useEffect, useMemo, useState } from 'react';
import { FilePlus2, Folder, FolderOpen, FileText, Bot, Trash2, Pencil, AppWindow, Settings, Archive, ArchiveRestore, SwatchBook, FolderInput } from 'lucide-react';
import type { DesignSystemInfo, ResourceInfo, SiteInfo } from '@openpaper/core';
import { useEditor, setState, toast } from '../state/store.ts';
import { client, loadHarnesses, refreshResources } from '../sync/session.ts';
import { askConfirm, askText } from '../ui/AskDialog.tsx';
import { toastUpdated } from '../ui/DesignSystemDialog.tsx';
import { AgentMark, Logo } from '../ui/Logo.tsx';
import { SiteDialog } from '../site/SiteDialog.tsx';
import { canMove } from './destinations.ts';
import { MoveDialog } from './MoveDialog.tsx';

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function Home() {
  const resources = useEditor((s) => s.resources);
  const connection = useEditor((s) => s.connection);
  const agents = useEditor((s) => s.agents);
  /** Whether any agent is connected: until one is, the empty home screen offers to connect one. */
  const anyConnected = useEditor((s) => s.harnesses?.some((h) => h.connected) ?? true);
  const [folderId, setFolderId] = useState<string | null>(null);
  /** The Archive: what the user (or an agent) archived, to restore or delete for good. */
  const [inArchive, setInArchive] = useState(false);
  const [sites, setSites] = useState<SiteInfo[]>([]);
  /** The live-site dialog: adding one (site null) or editing one. */
  const [siteDialog, setSiteDialog] = useState<{ site: SiteInfo | null } | null>(null);
  /** The file or folder being moved, while its dialog asks where to. */
  const [movingId, setMovingId] = useState<string | null>(null);
  const moving = resources.find((r) => r.id === movingId);

  useEffect(() => {
    if (connection !== 'open') return;
    void refreshResources();
    loadHarnesses().catch(() => {});
  }, [connection]);

  // Agents add and remove sites too: the list follows every change the server announces.
  useEffect(() => {
    if (connection !== 'open') return;
    client.request<SiteInfo[]>('sites.list').then(setSites).catch(() => {});
  }, [connection, resources]);

  const byNewest = (a: ResourceInfo, b: ResourceInfo) => (a.type === b.type ? b.updatedAt.localeCompare(a.updatedAt) : a.type === 'folder' ? -1 : 1);
  const items = useMemo(() => resources.filter((r) => r.parentId === folderId && !r.archivedAt).sort(byNewest), [resources, folderId]);
  /** Archived items whose folder isn't archived with them: a folder brings its contents back when it's restored. */
  const archived = useMemo(() => {
    const byId = new Map(resources.map((r) => [r.id, r]));
    return resources.filter((r) => r.archivedAt && !(r.parentId && byId.get(r.parentId)?.archivedAt)).sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));
  }, [resources]);
  const folder = folderId ? resources.find((r) => r.id === folderId && !r.archivedAt) : null;

  // The folder being shown was archived or deleted (by an agent, say): back to the top.
  useEffect(() => {
    if (folderId && resources.length && !folder) setFolderId(null);
  }, [folderId, folder, resources.length]);
  useEffect(() => {
    if (inArchive && !archived.length) setInArchive(false);
  }, [inArchive, archived.length]);

  /** Server errors (it went away, a name clash) show up as a toast instead of only in the console. */
  const report = (error: unknown) => toast(error instanceof Error ? error.message : String(error));

  async function createFile() {
    try {
      const { fileId } = await client.request<{ fileId: string }>('file.create', { parentId: folderId });
      location.hash = `#/file/${fileId}`;
    } catch (error) {
      report(error);
    }
  }

  /** Open a design kept as a folder (e.g. in a Git repository someone shared). It stays tracked there. */
  async function openDesignFolder() {
    try {
      const path = await client.request<string | null>('vcs.pickFolder', { title: 'Open a design folder, or the code project it’s in' });
      if (!path) return;
      const { fileId } = await client.request<{ fileId: string }>('vcs.openFolder', { path });
      location.hash = `#/file/${fileId}`;
    } catch (error) {
      report(error);
    }
  }

  async function createFolder() {
    const name = await askText({ title: 'New folder', label: 'Folder name', value: 'New folder', submit: 'Create' });
    if (!name) return;
    await client.request('folder.create', { name, parentId: folderId }).catch(report);
  }

  async function rename(r: ResourceInfo) {
    const name = await askText({ title: `Rename ${r.type}`, label: 'Name', value: r.name, submit: 'Rename' });
    if (!name || name === r.name) return;
    await client.request('resource.rename', { resourceId: r.id, name }).catch(report);
  }

  async function removeSite(site: SiteInfo) {
    const message = `Remove “${site.name}” from OpenPaper? Your project folder and its files stay as they are.`;
    if (!(await askConfirm({ title: 'Remove live site', message, submit: 'Remove', danger: true }))) return;
    try {
      await client.request('sites.delete', { id: site.id });
      setSites((list) => list.filter((s) => s.id !== site.id));
    } catch (error) {
      report(error);
    }
  }

  async function restore(r: ResourceInfo) {
    try {
      await client.request('resource.unarchive', { resourceId: r.id });
      toast(`Restored ${r.name}`);
    } catch (error) {
      report(error);
    }
  }

  async function move(r: ResourceInfo, to: ResourceInfo | null) {
    setMovingId(null);
    try {
      await client.request('resource.move', { resourceId: r.id, parentId: to?.id ?? null });
      toast(`Moved ${r.name} to ${to?.name ?? 'Files'}`);
      if (to && r.type === 'file') await offerTokens(r);
    } catch (error) {
      report(error);
    }
  }

  /** A file keeps its look when it moves: whether to take on the tokens of the folder's design system is asked. */
  async function offerTokens(file: ResourceInfo) {
    const { own, inherits, drift } = await client.request<DesignSystemInfo>('designSystem.get', { resourceId: file.id });
    const behind = drift.missing.length + drift.different.length;
    if (!inherits || own?.ownOnly || !behind) return;
    const message = `“${file.name}” now follows the design system of the folder “${inherits.name}”, and ${behind === 1 ? '1 token isn’t' : `${behind} tokens aren’t`} in step with it. Updating can change how the file looks.`;
    if (!(await askConfirm({ title: 'Update its tokens?', message, submit: 'Update tokens', cancel: 'Not now' }))) return;
    const { updated } = await client.request<{ updated: string[] }>('designSystem.applyTokens', { resourceId: file.id });
    toastUpdated(updated);
  }

  function deleteMessage(r: ResourceInfo): string {
    if (r.type === 'file') return `Delete “${r.name}”? This can’t be undone.`;
    const parent = resources.find((p) => p.id === r.parentId);
    const inside = resources.some((c) => c.parentId === r.id && !c.archivedAt);
    const contents = r.archivedAt ? ' What’s inside it stays in the Archive.' : inside ? ` What’s inside it moves to ${parent ? `“${parent.name}”` : 'Files'}.` : '';
    return `Delete the folder “${r.name}”${r.designSystem ? ' and its design system' : ''}? This can’t be undone.${contents}`;
  }

  async function remove(r: ResourceInfo) {
    if (!(await askConfirm({ title: `Delete ${r.type}`, message: deleteMessage(r), submit: 'Delete', danger: true }))) return;
    try {
      await client.request('resource.delete', { resourceId: r.id });
      toast(`Deleted ${r.name}`);
    } catch (error) {
      report(error);
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--op-panel-2)' }}>
      <header className="op-home-header">
        <Logo />
        <div style={{ flex: 1 }} />
        <span className="op-badge" title="Server connection" style={{ marginRight: 4 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: 99,
              background: connection === 'open' ? 'var(--op-success)' : 'var(--op-danger)',
            }}
          />
          {connection === 'open' ? 'Local server' : 'Connecting…'}
        </span>
        <button className="op-btn outline" title="Open the site you're building and edit it with the agent" onClick={() => setSiteDialog({ site: null })}>
          <AppWindow size={15} /> Open live site
        </button>
        <button className="op-btn outline" title="Open a design folder, or the code project it’s kept in" onClick={() => void openDesignFolder()}>
          <FolderOpen size={15} /> Open folder
        </button>
        <button className="op-btn primary" onClick={createFile}>
          <FilePlus2 size={15} /> New file
        </button>
        <button className="op-icon-btn" title="Settings: connect and disconnect agents" aria-label="Settings" onClick={() => setState({ showSettings: true })}>
          <Settings size={16} />
        </button>
      </header>

      <main className="op-scroll" style={{ flex: 1, padding: '28px 32px' }}>
        <div style={{ maxWidth: 1080, margin: '0 auto' }}>
          {!folder && sites.length > 0 && (
            <section style={{ marginBottom: 32 }}>
              <div className="op-row" style={{ marginBottom: 18, gap: 10 }}>
                <h1 style={{ flex: 1, fontSize: 20, margin: 0, fontWeight: 650, lineHeight: '28px' }}>Live sites</h1>
                <button className="op-btn" onClick={() => setSiteDialog({ site: null })}>
                  <AppWindow size={14} /> Add site
                </button>
              </div>
              <div className="op-file-grid">
                {sites.map((site) => {
                  const openSite = () => (location.hash = `#/site/${site.id}`);
                  return (
                    <div
                      key={site.id}
                      className="op-file-card"
                      role="button"
                      tabIndex={0}
                      aria-label={`Open site ${site.name}`}
                      onClick={openSite}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                        e.preventDefault();
                        openSite();
                      }}
                    >
                      <div className="op-file-thumb op-site-thumb">
                        <AppWindow size={28} />
                        <span className="op-truncate">{site.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
                      </div>
                      <div className="op-file-meta">
                        <div>
                          <div className="op-truncate" style={{ fontWeight: 550 }} title={site.name}>
                            {site.name}
                          </div>
                          <div className="op-label op-truncate" title={site.folder}>
                            {site.folder}
                          </div>
                        </div>
                        <button className="op-icon-btn small" title="Edit" onClick={(e) => (e.stopPropagation(), setSiteDialog({ site }))}>
                          <Pencil size={13} />
                        </button>
                        <button className="op-icon-btn small" title="Remove" onClick={(e) => (e.stopPropagation(), void removeSite(site))}>
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          <div className="op-row" style={{ marginBottom: 18, gap: 10 }}>
            <h1 className="op-truncate" style={{ flex: 1, fontSize: 20, margin: 0, fontWeight: 650, lineHeight: '28px' }} title={folder?.name}>
              {folder || inArchive ? (
                <>
                  <a href="#/" className="op-crumb" onClick={(e) => (e.preventDefault(), setFolderId(null), setInArchive(false))}>
                    Files
                  </a>{' '}
                  <span style={{ color: 'var(--op-text-3)' }}>/</span> {inArchive ? 'Archive' : folder!.name}
                </>
              ) : (
                'Files'
              )}
            </h1>
            {!folder && !inArchive && archived.length > 0 && (
              <button className="op-btn" title="Archived files and folders" onClick={() => setInArchive(true)}>
                <Archive size={14} /> Archive ({archived.length})
              </button>
            )}
            {folder && !inArchive && (
              <button className="op-btn" title="What every file in this folder follows" onClick={() => setState({ designSystemFor: folder.id })}>
                <SwatchBook size={14} /> {folder.designSystem ? 'Design system' : 'Add design system'}
              </button>
            )}
            {!inArchive && (
              <button className="op-btn" onClick={createFolder}>
                <Folder size={14} /> New folder
              </button>
            )}
          </div>

          {inArchive ? (
            <div className="op-file-grid">
              {archived.map((r) => {
                const openItem = () => {
                  if (r.type === 'file') location.hash = `#/file/${r.id}`;
                };
                return (
                  <div
                    key={r.id}
                    className={`op-file-card${r.type === 'folder' ? ' folder' : ''}`}
                    role={r.type === 'file' ? 'button' : undefined}
                    tabIndex={r.type === 'file' ? 0 : undefined}
                    aria-label={r.type === 'file' ? `Open file ${r.name}` : `Archived folder ${r.name}`}
                    onClick={openItem}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                      e.preventDefault();
                      openItem();
                    }}
                  >
                    <div className="op-file-thumb" style={r.thumbnail?.background ? { background: r.thumbnail.background } : undefined}>
                      {r.type === 'folder' ? (
                        <Folder size={34} />
                      ) : r.thumbnail ? (
                        <img src={r.thumbnail.url} alt="" draggable={false} decoding="async" loading="lazy" />
                      ) : (
                        <FileText size={30} />
                      )}
                    </div>
                    <div className="op-file-meta">
                      <div>
                        <div className="op-truncate" style={{ fontWeight: 550 }} title={r.name}>
                          {r.name}
                        </div>
                        <div className="op-label op-truncate">Archived {timeAgo(r.archivedAt!)}</div>
                      </div>
                      <button className="op-icon-btn small" title="Restore" onClick={(e) => (e.stopPropagation(), void restore(r))}>
                        <ArchiveRestore size={13} />
                      </button>
                      <button className="op-icon-btn small" title="Delete for good" onClick={(e) => (e.stopPropagation(), void remove(r))}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : items.length === 0 ? (
            <div
              style={{
                border: '1px dashed var(--op-border-strong)',
                borderRadius: 12,
                padding: '48px 24px',
                textAlign: 'center',
                background: 'var(--op-panel)',
              }}
            >
              <AgentMark size={26} />
              <h2 style={{ fontSize: 16, margin: '10px 0 6px' }}>Design with your AI agent</h2>
              <p style={{ color: 'var(--op-text-2)', maxWidth: 460, margin: '0 auto 16px', lineHeight: 1.55 }}>
                Create a file, connect Claude Code, Cursor, Codex or any MCP client, and watch it draw on the canvas in
                real time. Everything stays on your machine.
              </p>
              <div className="op-row" style={{ justifyContent: 'center' }}>
                <button className="op-btn primary" onClick={createFile}>
                  <FilePlus2 size={15} /> New file
                </button>
                {!anyConnected && (
                  <button className="op-btn outline" onClick={() => setState({ showSettings: true })}>
                    <Bot size={15} /> Connect an agent
                  </button>
                )}
                <button className="op-btn outline" onClick={() => setSiteDialog({ site: null })}>
                  <AppWindow size={15} /> Open live site
                </button>
              </div>
            </div>
          ) : (
            <div className="op-file-grid">
              {items.map((r) => {
                const openItem = () => (r.type === 'folder' ? setFolderId(r.id) : (location.hash = `#/file/${r.id}`));
                return (
                  <div
                    key={r.id}
                    className={`op-file-card${r.type === 'folder' ? ' folder' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Open ${r.type} ${r.name}`}
                    onClick={openItem}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                      e.preventDefault();
                      openItem();
                    }}
                  >
                    <div className="op-file-thumb" style={r.thumbnail?.background ? { background: r.thumbnail.background } : undefined}>
                      {r.type === 'folder' ? (
                        <Folder size={34} />
                      ) : r.thumbnail ? (
                        // A new version swaps in place: the browser keeps the old image until the new one is decoded.
                        <img src={r.thumbnail.url} alt="" draggable={false} decoding="async" loading="lazy" />
                      ) : (
                        <FileText size={30} />
                      )}
                    </div>
                    <div className="op-file-meta">
                      <div>
                        <div className="op-truncate" style={{ fontWeight: 550 }} title={r.name}>
                          {r.name}
                        </div>
                        <div className="op-label op-truncate">{r.type === 'folder' ? (r.designSystem ? 'Folder · Design system' : 'Folder') : `Edited ${timeAgo(r.updatedAt)}`}</div>
                      </div>
                      <button className="op-icon-btn small" title="Rename" onClick={(e) => (e.stopPropagation(), void rename(r))}>
                        <Pencil size={13} />
                      </button>
                      {canMove(r, resources) && (
                        <button className="op-icon-btn small" title="Move" onClick={(e) => (e.stopPropagation(), setMovingId(r.id))}>
                          <FolderInput size={13} />
                        </button>
                      )}
                      <button className="op-icon-btn small" title="Delete" onClick={(e) => (e.stopPropagation(), void remove(r))}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {agents.length > 0 && <p className="op-label" style={{ marginTop: 16 }}>{agents.length === 1 ? '1 agent is' : `${agents.length} agents are`} working in OpenPaper now</p>}
        </div>
      </main>
      {moving && <MoveDialog item={moving} onMove={(to) => void move(moving, to)} onClose={() => setMovingId(null)} />}
      {siteDialog && (
        <SiteDialog
          site={siteDialog.site ?? undefined}
          onClose={() => setSiteDialog(null)}
          onSaved={(saved) => {
            setSiteDialog(null);
            if (siteDialog.site) setSites((list) => list.map((s) => (s.id === saved.id ? saved : s)));
            else location.hash = `#/site/${saved.id}`;
          }}
        />
      )}
    </div>
  );
}
