import { useState } from 'react';
import { X } from 'lucide-react';
import { displayName } from '@openpaper/core';
import { useEditor } from '../state/store.ts';
import { command } from '../sync/session.ts';
import { useEscape } from '../ui/useEscape.ts';
import { selectedNodes } from './actions.ts';
import { repeatCell, repeatGrid, type RepeatGrid } from './arrange-actions.ts';
import { renameAll, type RenameRule } from './batch-rename.ts';
import { setView, useView } from './view-prefs.ts';

/** Dialogs that work on the selected layers. */
export function LayerDialogs() {
  const dialog = useView((v) => v.dialog);
  const some = useEditor((s) => s.selection.length > 0);
  if (!dialog || !some) return null;
  return dialog === 'rename' ? <RenameDialog /> : <RepeatDialog />;
}

function Shell({ title, submit, disabled, onSubmit, children }: { title: string; submit: string; disabled?: boolean; onSubmit: () => void; children: React.ReactNode }) {
  const close = () => setView({ dialog: null });
  useEscape(close);
  return (
    <div className="op-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="op-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: 400 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (disabled) return;
          close();
          onSubmit();
        }}
      >
        <header>
          <span>{title}</span>
          <button type="button" className="op-icon-btn" title="Close" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <div className="body op-dialog-form">
          {children}
          <div className="footer">
            <button type="button" className="op-btn" onClick={close}>
              Cancel
            </button>
            <button className="op-btn primary" disabled={disabled}>
              {submit}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

const TOKENS: Array<{ token: string; label: string; title: string }> = [
  { token: '$&', label: 'Current name', title: 'The name (or the part that matched)' },
  { token: '$n', label: 'Number ↑', title: 'Counts up; $nnn writes 001' },
  { token: '$N', label: 'Number ↓', title: 'Counts down' },
];

function RenameDialog() {
  const [nodes] = useState(selectedNodes);
  const [rule, setRule] = useState<RenameRule>({ match: '', to: '', start: 1 });
  const names = nodes.map(displayName);
  const next = renameAll(names, rule);
  const changed = next.flatMap((name, i) => (name !== names[i] ? [{ nodeId: nodes[i]!.id, name }] : []));
  return (
    <Shell title={`Rename ${nodes.length} layers`} submit="Rename" disabled={!changed.length} onSubmit={() => void command({ type: 'renameLayers', items: changed })}>
      <label className="op-field">
        <span className="op-label">Rename to</span>
        <input className="op-input" autoFocus placeholder="Card $n" value={rule.to} onChange={(e) => setRule({ ...rule, to: e.target.value })} />
      </label>
      <div className="op-row">
        {TOKENS.map((t) => (
          <button key={t.token} type="button" className="op-btn outline compact" title={t.title} onClick={() => setRule({ ...rule, to: `${rule.to}${rule.to && !/\s$/.test(rule.to) ? ' ' : ''}${t.token}` })}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="op-grid-2">
        <label className="op-field">
          <span className="op-label">Only the part that matches</span>
          <input className="op-input" placeholder="Whole name" title="Text or a regular expression" value={rule.match} onChange={(e) => setRule({ ...rule, match: e.target.value })} />
        </label>
        <label className="op-field">
          <span className="op-label">Numbers start at</span>
          <input className="op-input" type="number" value={rule.start} onChange={(e) => setRule({ ...rule, start: Math.trunc(Number(e.target.value)) || 0 })} />
        </label>
      </div>
      <div className="op-rename-list op-scroll" aria-label="New names">
        {names.map((name, i) => (
          <div key={nodes[i]!.id} className={next[i] === name ? 'same' : undefined}>
            <span className="op-truncate" title={name}>
              {name}
            </span>
            <span className="op-truncate" title={next[i]}>
              {next[i]}
            </span>
          </div>
        ))}
      </div>
    </Shell>
  );
}

const MAX_COPIES = 400;
let lastGrid: RepeatGrid = { columns: 3, rows: 2, gapX: 16, gapY: 16 };

function RepeatDialog() {
  const [cell] = useState(repeatCell);
  const [grid, setGrid] = useState(lastGrid);
  const count = grid.columns * grid.rows - 1;
  const field = (key: keyof RepeatGrid, label: string, min: number) => (
    <label className="op-field">
      <span className="op-label">{label}</span>
      <input
        className="op-input"
        type="number"
        min={min}
        autoFocus={key === 'columns'}
        value={grid[key]}
        onChange={(e) => setGrid({ ...grid, [key]: Math.max(min, Math.trunc(Number(e.target.value)) || min) })}
        onFocus={(e) => e.currentTarget.select()}
      />
    </label>
  );
  const width = cell ? cell.width * grid.columns + grid.gapX * (grid.columns - 1) : 0;
  const height = cell ? cell.height * grid.rows + grid.gapY * (grid.rows - 1) : 0;
  const ok = count > 0 && count <= MAX_COPIES;
  return (
    <Shell
      title="Repeat in a grid"
      submit={ok ? `Add ${count} cop${count === 1 ? 'y' : 'ies'}` : 'Add copies'}
      disabled={!ok}
      onSubmit={() => {
        lastGrid = grid;
        void repeatGrid(grid);
      }}
    >
      <div className="op-grid-2">
        {field('columns', 'Columns', 1)}
        {field('rows', 'Rows', 1)}
        {field('gapX', 'Gap between columns', -5000)}
        {field('gapY', 'Gap between rows', -5000)}
      </div>
      {cell && ok && width > 0 && height > 0 && (
        <svg className="op-repeat-preview" viewBox={`0 0 ${width} ${height}`} aria-hidden>
          {Array.from({ length: count + 1 }, (_, i) => (
            <rect
              key={i}
              x={(i % grid.columns) * (cell.width + grid.gapX)}
              y={Math.floor(i / grid.columns) * (cell.height + grid.gapY)}
              width={cell.width}
              height={cell.height}
              className={i ? undefined : 'first'}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      )}
      <p className="op-label" style={{ margin: 0 }}>
        {count > MAX_COPIES ? `That is ${count} copies: keep it to ${MAX_COPIES} at a time.` : `The whole grid is ${Math.round(width)} × ${Math.round(height)}.`}
      </p>
    </Shell>
  );
}
