import { useEffect, useState } from 'react';
import { SwatchBook } from 'lucide-react';
import type { DesignSystemInfo, DesignSystemSource } from '@openpaper/core';
import { setState, toast, useEditor } from '../../state/store.ts';
import { client } from '../../sync/session.ts';
import { toastUpdated } from '../../ui/DesignSystemDialog.tsx';

/** A source as a line: what it is, and which folder it comes from unless it is the file's own. */
function describe(source: DesignSystemSource, fileId: string): string {
  const what = source.kind === 'text' ? 'Guidelines' : source.name;
  return source.on.id === fileId ? what : `${what} · ${source.on.name}`;
}

/** At the top of the Tokens panel: the design system the open file follows, and whether its tokens are in step. */
export function DesignSystemSection() {
  const fileId = useEditor((s) => s.doc?.id);
  const preview = useEditor((s) => s.preview !== null);
  // Both change what this shows: the file's own tokens, and anything about the folders and design systems.
  const tokens = useEditor((s) => s.doc?.tokens);
  const resources = useEditor((s) => s.resources);
  const [info, setInfo] = useState<DesignSystemInfo | null>(null);

  useEffect(() => {
    if (!fileId || preview) return;
    let live = true;
    client
      .request<DesignSystemInfo>('designSystem.get', { resourceId: fileId })
      .then((next) => live && setInfo(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [fileId, preview, tokens, resources]);

  // An older version shows its own tokens, and nothing in it can change.
  if (!fileId || preview || !info) return null;
  const { sources, drift } = info;
  const behind = drift.missing.length + drift.different.length;

  const update = () =>
    client
      .request<{ updated: string[] }>('designSystem.applyTokens', { resourceId: fileId })
      .then(({ updated }) => toastUpdated(updated))
      .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error)));

  return (
    <div style={{ marginBottom: 14 }}>
      <div className="op-section-title" style={{ marginBottom: 4 }}>
        Design system
        {sources.length > 0 && (
          <button className="op-btn compact" onClick={() => setState({ designSystemFor: fileId })}>
            Edit
          </button>
        )}
      </div>
      {sources.map((source, i) => (
        <div key={i} className="op-truncate" style={{ lineHeight: '22px', color: source.error ? 'var(--op-danger)' : 'var(--op-text-2)' }} title={source.error ?? source.path ?? describe(source, fileId)}>
          {describe(source, fileId)}
        </div>
      ))}
      {behind > 0 && (
        <div className="op-row" style={{ marginTop: 6 }}>
          <span className="op-label" style={{ flex: 1 }}>
            {behind === 1 ? '1 token isn’t' : `${behind} tokens aren’t`} in step with it
          </span>
          <button className="op-btn compact outline" onClick={() => void update()}>
            Update
          </button>
        </div>
      )}
      {!sources.length && (
        <button className="op-btn outline" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setState({ designSystemFor: fileId })}>
          <SwatchBook size={14} /> Add a design system
        </button>
      )}
    </div>
  );
}
