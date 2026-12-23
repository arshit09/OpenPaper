import { useMemo, useState } from 'react';
import { Folder, Home as HomeIcon, X } from 'lucide-react';
import type { ResourceInfo } from '@openpaper/core';
import { useEditor } from '../state/store.ts';
import { useEscape } from '../ui/useEscape.ts';
import { destinationsFor } from './destinations.ts';

/** Asks where to move a file or folder: a click on a folder moves it there. */
export function MoveDialog({ item, onMove, onClose }: { item: ResourceInfo; onMove: (to: ResourceInfo | null) => void; onClose: () => void }) {
  const resources = useEditor((s) => s.resources);
  const destinations = useMemo(() => destinationsFor(item, resources), [item, resources]);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const cancel = () => {
    onClose();
    opener?.focus?.();
  };
  useEscape(cancel);

  const title = `Move “${item.name}” to`;
  const rows = [{ folder: null, depth: 0 }, ...destinations.map((d) => ({ ...d, depth: d.depth + 1 }))];
  const first = rows.findIndex(({ folder }) => (folder?.id ?? null) !== item.parentId);
  return (
    <div className="op-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div className="op-dialog" role="dialog" aria-modal="true" aria-label={title} style={{ width: 'min(400px, 100%)' }}>
        <header>
          <span>
            <span className="op-truncate">{title}</span>
          </span>
          <button className="op-icon-btn" title="Close" aria-label="Close" onClick={cancel}>
            <X size={16} />
          </button>
        </header>
        <div className="body" style={{ padding: 8 }}>
          {rows.map(({ folder, depth }, i) => {
            const here = (folder?.id ?? null) === item.parentId;
            return (
              <button key={folder?.id ?? 'top'} className="op-menu-item" style={{ height: 32, paddingLeft: 8 + depth * 18 }} disabled={here} autoFocus={i === first} onClick={() => onMove(folder)}>
                {folder ? <Folder size={14} style={{ flexShrink: 0 }} /> : <HomeIcon size={14} style={{ flexShrink: 0 }} />}
                <span className="op-truncate">{folder?.name ?? 'Files'}</span>
                {(here || folder?.designSystem) && (
                  <span className="op-label" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                    {here ? 'It’s here now' : 'Design system'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
