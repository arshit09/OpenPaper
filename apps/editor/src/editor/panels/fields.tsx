/** Fields of the inspector, shared by its sections. */
import { useEffect, useRef, useState } from 'react';
import type { NodeRecord, StyleInput } from '@openpaper/core';
import { getState, setState } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { ColorSwatch } from '../../ui/ColorSwatch.tsx';
import { readEntry, splitValue, stepValue } from '../number-field.ts';
import { getView } from '../view-prefs.ts';

export function common(nodes: NodeRecord[], prop: string): string | undefined | null {
  const values = new Set(nodes.map((n) => n.styles[prop]));
  return values.size === 1 ? [...values][0] : null; // null = mixed
}

export function apply(nodes: NodeRecord[], styles: StyleInput) {
  if (!nodes.length) return;
  void command({ type: 'updateStyles', updates: [{ nodeIds: nodes.map((n) => n.id), styles }] });
}

/** Show values for `prop` on the canvas without saving them (null drops the preview). */
function preview(ids: string[], prop: string, valueOf: ((id: string) => string | undefined) | null) {
  setState((s) => {
    const transient = { ...s.transient };
    for (const id of ids) {
      const { [prop]: _, ...rest } = transient[id] ?? {};
      const value = valueOf?.(id);
      if (value !== undefined) transient[id] = { ...rest, [prop]: value };
      else if (Object.keys(rest).length) transient[id] = rest;
      else delete transient[id];
    }
    return { transient };
  });
}

/** How far a key press goes: with Shift the big step, with Alt a tenth. */
function stepSize(e: { shiftKey: boolean; altKey: boolean }, step: number, unit: string): number {
  const { nudge, bigNudge } = getView();
  const lengths = unit === 'px' && step === 1;
  if (e.altKey) return step / 10;
  if (e.shiftKey) return lengths ? bigNudge : step * 10;
  return lengths ? nudge : step;
}

/** Pixels the pointer goes on a label before it starts changing the value. */
const SCRUB_FROM = 3;
/** Quiet time after which stepped values are saved: holding an arrow key is one undo step. */
const SAVE_AFTER = 500;

/** Makes a field's label a handle to drag its value with. */
function scrubber(start: () => void, step: (e: PointerEvent, steps: number) => void, save: () => void, cancel: () => void) {
  return (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const from = e.clientX;
    let last = from;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - from) < SCRUB_FROM) return;
      if (!dragging) {
        dragging = true;
        last = ev.clientX;
        start();
      }
      const steps = Math.trunc(ev.clientX - last);
      if (!steps) return;
      last += steps;
      step(ev, steps);
    };
    const end = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      if (!dragging) return;
      // The click that follows would put the caret in the field.
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true));
      if (ev.type === 'pointerup') save();
      else cancel();
    };
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
}
const swallow = (e: Event) => {
  e.preventDefault();
  e.stopPropagation();
};

/**
 * Field bound to a style property. Lengths take plain numbers, sums (`100+20`) and changes (`*2`, also when the
 * selection is mixed); the arrow keys and dragging the label step the value.
 */
export function StyleField({
  nodes,
  prop,
  label,
  hint,
  placeholder,
  unit = 'px',
  text,
  width,
  step = 1,
  min,
  max,
  initial = 0,
  measure,
}: {
  nodes: NodeRecord[];
  prop: string;
  label?: React.ReactNode;
  /** Tooltip naming the property (for icon labels). */
  hint?: string;
  placeholder?: string;
  /** Added to a plain number ('' for none). */
  unit?: string;
  /** Not a number: kept exactly as typed. */
  text?: boolean;
  width?: number;
  /** One press of an arrow key; by unit when that makes a difference. */
  step?: number | Record<string, number>;
  min?: number;
  max?: number;
  /** What stepping starts from when nothing is set. */
  initial?: number;
  /** The size on screen of a layer whose value isn't a number (`fit-content`). */
  measure?: (id: string) => number | undefined;
}) {
  const value = common(nodes, prop);
  const shown = value === null ? '' : (value ?? '');
  const [draft, setDraft] = useState(shown);
  /** Stepped values that aren't saved yet, and the layers they are for (the selection may move on). */
  const stepped = useRef<{ nodes: NodeRecord[]; values: Map<string, string> } | null>(null);
  const timer = useRef(0);
  useEffect(() => {
    if (!stepped.current) setDraft(shown);
  }, [shown]);

  const ids = nodes.map((n) => n.id);
  const startOf = (n: NodeRecord): string => {
    const own = n.styles[prop];
    if (own && splitValue(own)) return own;
    const size = measure?.(n.id);
    return own && size === undefined ? own : `${size ?? initial}${unit}`;
  };
  const write = async (to: NodeRecord[], values: Map<string, string>) => {
    const groups = new Map<string, string[]>();
    for (const n of to) {
      const v = values.get(n.id);
      if (v !== undefined && v !== (n.styles[prop] ?? '')) groups.set(v, [...(groups.get(v) ?? []), n.id]);
    }
    if (groups.size) await command({ type: 'updateStyles', updates: [...groups].map(([v, nodeIds]) => ({ nodeIds, styles: { [prop]: v || null } })) }).catch(() => {});
    return groups.size > 0;
  };

  const saveSteps = () => {
    clearTimeout(timer.current);
    const done = stepped.current;
    if (!done) return;
    stepped.current = null;
    // The preview stays until the design has the value, unless stepping has gone on meanwhile.
    void write(done.nodes, done.values).then(() => {
      if (!stepped.current) preview(done.nodes.map((n) => n.id), prop, null);
    });
  };
  const cancelSteps = () => {
    clearTimeout(timer.current);
    if (stepped.current) preview(ids, prop, null);
    stepped.current = null;
    setDraft(shown);
  };
  const saveRef = useRef(saveSteps);
  saveRef.current = saveSteps;
  // Another selection (or the panel closing) saves what was stepped.
  useEffect(() => () => saveRef.current(), [ids.join()]);

  const stepBy = (e: { shiftKey: boolean; altKey: boolean }, steps: number) => {
    if (getState().preview) return;
    const typed = !stepped.current && draft.trim() !== shown ? draft.trim() : null;
    const values = new Map<string, string>();
    for (const n of nodes) {
      const from = stepped.current?.values.get(n.id) ?? (typed === null ? startOf(n) : readEntry(typed, startOf(n), unit));
      const by = (u: string) => stepSize(e, typeof step === 'number' ? step : (step[u] ?? 1), u);
      const next = stepValue(from, steps, by(splitValue(from)?.unit ?? unit), unit, min, max);
      if (next !== null) values.set(n.id, next);
    }
    if (!values.size) return;
    stepped.current = { nodes, values };
    preview(ids, prop, (id) => values.get(id));
    const all = new Set(values.values());
    setDraft(all.size === 1 ? [...all][0]! : '');
  };

  const commit = () => {
    if (stepped.current) return saveSteps();
    const typed = draft.trim();
    if (typed === shown) return;
    const values = new Map(nodes.map((n) => [n.id, text || !typed ? typed : readEntry(typed, startOf(n), unit)]));
    void write(nodes, values).then((changed) => !changed && setDraft(shown));
  };

  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, width }}>
      {label && (
        <span className={`op-field-icon${text ? '' : ' scrub'}`} title={hint} onPointerDown={text ? undefined : scrubber(() => {}, stepBy, saveSteps, cancelSteps)}>
          {label}
        </span>
      )}
      <input
        className="op-input"
        aria-label={hint}
        value={draft}
        placeholder={value === null ? 'Mixed' : placeholder}
        onChange={(e) => {
          if (stepped.current) saveSteps();
          setDraft(e.target.value);
        }}
        onFocus={(e) => !text && e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') cancelSteps();
          else if (!text && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            stepBy(e, e.key === 'ArrowUp' ? 1 : -1);
            clearTimeout(timer.current);
            timer.current = window.setTimeout(() => saveRef.current(), SAVE_AFTER);
          }
        }}
      />
    </label>
  );
}

/** A plain number that isn't a style. Takes sums and changes too; null shows as mixed. */
export function NumberField({
  value,
  label,
  hint,
  min,
  max,
  step = 1,
  onCommit,
}: {
  value: number | null;
  label?: React.ReactNode;
  hint: string;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: number) => void;
}) {
  const shown = value === null ? '' : String(value);
  const [draft, setDraft] = useState(shown);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => setDraft(shown), [shown]);
  const commit = () => {
    const typed = draftRef.current.trim();
    const n = splitValue(typed ? readEntry(typed, shown, '') : '')?.n;
    if (n === undefined || typed === shown) return setDraft(shown);
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  const stepBy = (e: { shiftKey: boolean; altKey: boolean }, steps: number) => {
    const next = stepValue(readEntry(draftRef.current, shown, ''), steps, stepSize(e, step, ''), '', min, max);
    if (next === null) return;
    draftRef.current = next;
    setDraft(next);
  };
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
      {label && (
        <span className="op-field-icon scrub" title={hint} onPointerDown={scrubber(() => {}, stepBy, commit, () => setDraft(shown))}>
          {label}
        </span>
      )}
      <input
        className="op-input"
        aria-label={hint}
        title={hint}
        value={draft}
        placeholder={value === null ? 'Mixed' : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') setDraft(shown);
          else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            stepBy(e, e.key === 'ArrowUp' ? 1 : -1);
          }
        }}
      />
    </label>
  );
}

/** One context for reading colours back (the Inspector renders often; a canvas each time adds up). */
let colorContext: CanvasRenderingContext2D | null = null;

export function toHex(color: string | undefined | null): string {
  if (!color) return '#000000';
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^#[0-9a-f]{3}$/i.test(color)) return `#${color.slice(1).split('').map((c) => c + c).join('')}`;
  const ctx = (colorContext ??= document.createElement('canvas').getContext('2d')!);
  ctx.fillStyle = '#000';
  ctx.fillStyle = color;
  const v = ctx.fillStyle;
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#000000';
}

/** A colour with its swatch: `value` null means the layers differ. */
export function ColorInput({
  label,
  value,
  onPreview,
  onCommit,
}: {
  label: string;
  value: string | undefined | null;
  onPreview?: (hex: string | null) => void;
  /** null: the field was emptied. */
  onCommit: (color: string | null) => void | Promise<unknown>;
}) {
  const [draft, setDraft] = useState(value ?? '');
  useEffect(() => setDraft(value ?? ''), [value]);
  return (
    <div className="op-row">
      <span className="op-label op-prop-label">{label}</span>
      <ColorSwatch hex={toHex(value)} color={value ?? 'transparent'} title={label} onPreview={onPreview} onCancel={() => onPreview?.(null)} onCommit={(hex) => onCommit(hex.toUpperCase())} />
      <input
        className="op-input"
        aria-label={label}
        value={draft}
        placeholder={value === null ? 'Mixed' : 'none'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() !== (value ?? '') && void onCommit(draft.trim() || null)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </div>
  );
}

export function ColorField({ nodes, prop, label }: { nodes: NodeRecord[]; prop: string; label: string }) {
  const ids = nodes.map((n) => n.id);
  return (
    <ColorInput
      label={label}
      value={common(nodes, prop)}
      onPreview={(hex) => preview(ids, prop, hex === null ? null : () => hex)}
      onCommit={(color) =>
        command({ type: 'updateStyles', updates: [{ nodeIds: ids, styles: { [prop]: color } }] })
          .catch(() => {})
          .finally(() => preview(ids, prop, null))
      }
    />
  );
}

export function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="op-section">
      <div className="op-section-title">
        <span>{title}</span>
        {right}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T | null; options: Array<{ id: T; icon?: React.ReactNode; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="op-toolbar" style={{ padding: 2 }}>
      {options.map((o) => (
        <button
          key={o.id}
          title={o.label}
          className={`op-icon-btn small${value === o.id ? ' active' : ''}`}
          style={{ width: o.icon ? 26 : 'auto', padding: o.icon ? 0 : '0 6px', fontSize: 11 }}
          onClick={() => onChange(o.id)}
        >
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
}
