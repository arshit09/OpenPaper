import { useEffect, useMemo, useState } from 'react';
import { FileText, FolderOpen, Frame, Loader2, SwatchBook, X } from 'lucide-react';
import { mergeDesignTokens, parseDesignTokens, resolveTokenValue, type DesignSystem, type DesignSystemInfo } from '@openpaper/core';
import { setState, toast, useEditor } from '../state/store.ts';
import { client } from '../sync/session.ts';
import { Select } from './Select.tsx';
import { useEscape } from './useEscape.ts';

const EXAMPLE = `Calm and friendly. Short sentences, sentence case everywhere.
Buttons are pills. One accent colour per screen.

--color-primary: #1f6feb;
--font-sans: Inter, sans-serif;
--radius-md: 8px;

https://example.com/our-brand-guide`;

const EMPTY: DesignSystem = { text: '' };

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Say which files' tokens changed, after saving or updating a design system. */
export function toastUpdated(updated: string[]): void {
  toast(updated.length ? `Updated the tokens in ${count(updated.length, 'file')}` : 'Tokens are up to date');
}

/** Set the design system of a file, or of a folder for every file in it. */
export function DesignSystemDialog({ resourceId }: { resourceId: string }) {
  const resources = useEditor((s) => s.resources);
  const [info, setInfo] = useState<DesignSystemInfo | null>(null);
  const [draft, setDraft] = useState<DesignSystem>(EMPTY);
  const [updateTokens, setUpdateTokens] = useState(true);
  const [busy, setBusy] = useState(false);
  const close = () => setState({ designSystemFor: null });
  useEscape(close);

  useEffect(() => {
    client.request<DesignSystemInfo>('designSystem.get', { resourceId }).then(
      (loaded) => {
        setInfo(loaded);
        setDraft(loaded.own ?? EMPTY);
      },
      (error: unknown) => {
        toast(message(error));
        close();
      }
    );
  }, [resourceId]);

  const resource = resources.find((r) => r.id === resourceId);
  const isFolder = resource?.type === 'folder';
  const { text, link, ownOnly } = draft;
  const tokens = useMemo(() => mergeDesignTokens([parseDesignTokens(text)]), [text]);
  const saved = info?.own ?? EMPTY;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const files = resources.filter((r) => r.type === 'file' && r.id !== resourceId && !r.archivedAt).sort((a, b) => a.name.localeCompare(b.name));
  const linkedName = link && (link.kind === 'document' ? link.path : (resources.find((r) => r.id === link.fileId)?.name ?? 'Deleted file'));
  const linkError = info?.sources.find((s) => s.on.id === resourceId && s.error && JSON.stringify(saved.link) === JSON.stringify(link))?.error;

  async function pickDocument() {
    try {
      const path = await client.request<string | null>('designSystem.pickDocument');
      if (path) setDraft((d) => ({ ...d, link: { kind: 'document', path } }));
    } catch (error) {
      toast(message(error));
    }
  }

  async function save(system: DesignSystem) {
    setBusy(true);
    try {
      const { updated } = await client.request<{ updated: string[] }>('designSystem.set', { resourceId, system, updateTokens });
      close();
      if (updated.length) toastUpdated(updated);
      else toast(system.text || system.link ? 'Saved the design system' : 'Removed the design system');
    } catch (error) {
      toast(message(error), 5000);
      setBusy(false);
    }
  }

  return (
    // A click outside doesn't throw away what was just pasted.
    <div className="op-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !dirty && close()}>
      <form
        className="op-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Design system"
        style={{ width: 'min(560px, 100%)' }}
        onSubmit={(e) => {
          e.preventDefault();
          void save(draft);
        }}
      >
        <header>
          <span>
            <SwatchBook size={16} style={{ flexShrink: 0 }} />
            <span className="op-truncate">Design system{resource ? ` for ${resource.name}` : ''}</span>
          </span>
          <button type="button" className="op-icon-btn" title="Close" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>
        {!info ? (
          <div className="body op-row op-label">
            <Loader2 size={13} className="op-spin" /> Loading…
          </div>
        ) : (
          <div className="body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <p style={{ margin: 0, color: 'var(--op-text-2)', lineHeight: 1.55 }}>
              {isFolder
                ? 'Every file in this folder follows it: agents read it before they design, and new files start with its tokens.'
                : 'Agents read it before they design in this file.'}
            </p>
            {info.inherits && (
              <label className="op-check">
                <input type="checkbox" checked={!ownOnly} onChange={(e) => setDraft({ ...draft, ownOnly: !e.target.checked || undefined })} />
                <span>
                  Also follow the design system of the folder “{info.inherits.name}”
                  <span className="op-label">Where the two disagree, this {isFolder ? 'folder' : 'file'}’s wins.</span>
                </span>
              </label>
            )}
            <label className="op-field">
              <span className="op-label">Guidelines, tokens and links</span>
              <textarea
                className="op-input op-design-system-text"
                rows={12}
                autoFocus
                placeholder={EXAMPLE}
                value={text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                spellCheck={false}
              />
              <span className="op-label op-site-hint">
                {tokens.length ? (
                  <>
                    {tokens
                      .filter((t) => t.type === 'color')
                      .slice(0, 8)
                      .map((t) => (
                        <span key={t.name} className="op-swatch" title={t.name}>
                          <span style={{ background: resolveTokenValue(t.value, tokens.map((x) => ({ ...x, id: x.name }))) }} />
                        </span>
                      ))}
                    {count(tokens.length, 'token')} found
                  </>
                ) : (
                  'Paste anything agents should know. Tokens are picked up from CSS variables and JSON.'
                )}
              </span>
            </label>
            <div className="op-field">
              <span className="op-label">Linked design system</span>
              {link ? (
                <div className="op-row">
                  {link.kind === 'document' ? <FileText size={14} style={{ flexShrink: 0 }} /> : <Frame size={14} style={{ flexShrink: 0 }} />}
                  <span className="op-truncate" style={{ flex: 1 }} title={linkedName}>
                    {linkedName}
                  </span>
                  <button type="button" className="op-icon-btn small" title="Remove link" aria-label="Remove link" onClick={() => setDraft({ ...draft, link: undefined })}>
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <div className="op-row">
                  <Select
                    value=""
                    options={files.map((f) => ({ value: f.id, label: f.name }))}
                    placeholder={files.length ? 'An OpenPaper file…' : 'No other OpenPaper files'}
                    disabled={!files.length}
                    aria-label="Link an OpenPaper file"
                    onChange={(fileId: string) => setDraft({ ...draft, link: { kind: 'file', fileId } })}
                  />
                  <button type="button" className="op-btn" onClick={() => void pickDocument()}>
                    <FolderOpen size={14} /> Choose a document…
                  </button>
                </div>
              )}
              <span className="op-label op-site-hint">
                {linkError ? (
                  <span style={{ color: 'var(--op-danger)' }}>{linkError}</span>
                ) : (
                  'A Markdown, text, CSS or JSON file, or another design. It stays linked, so its changes count here too.'
                )}
              </span>
            </div>
            {(!isFolder || info.fileCount > 0) && (
              <label className="op-check">
                <input type="checkbox" checked={updateTokens} onChange={(e) => setUpdateTokens(e.target.checked)} />
                <span>
                  {isFolder ? `Update the tokens in the ${info.fileCount === 1 ? 'file' : `${info.fileCount} files`} already here` : 'Put its tokens in this file'}
                  <span className="op-label">Layers that use a token change with it.{isFolder ? ' Undo works in each file.' : ''}</span>
                </span>
              </label>
            )}
            <div className="footer">
              {info.own && (
                <button type="button" className="op-btn" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => void save({ ...EMPTY, ownOnly: saved.ownOnly })}>
                  Remove
                </button>
              )}
              <button type="button" className="op-btn" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="op-btn primary" disabled={busy || !dirty}>
                {busy && <Loader2 size={14} className="op-spin" />} Save
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
