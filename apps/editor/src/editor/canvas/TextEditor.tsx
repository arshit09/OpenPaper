import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { normalizeRuns, type StyleMap } from '@openpaper/core';
import { useEditor, getState, setState } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { elementFor, worldRectOf } from './geometry.ts';
import { backspaceItem, fillEditor, indentItem, inList, LIST_CSS, listFromMarker, readEditor, toggleList, type RichText } from './text-dom.ts';

const COPIED = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'color',
  'textAlign',
  'textTransform',
  'textDecoration',
  'textShadow',
  'wordSpacing',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontFeatureSettings',
  'fontVariant',
] as const;

/** In-place text editing over a Text node (same typography, scales with the canvas). */
export function TextEditor() {
  const id = useEditor((s) => s.editingTextId);
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const original = useRef<RichText & { styles: StyleMap }>({ styles: {} });
  /** What the editor started with: its HTML, and the styles its spans stand for. */
  const filled = useRef<{ html: string; styles: StyleMap[] }>({ html: '', styles: [] });

  useLayoutEffect(() => {
    if (!id) {
      setStyle(null);
      return;
    }
    const el = elementFor(id) as HTMLElement | null;
    const rect = worldRectOf(id);
    const node = getState().doc?.nodes[id];
    if (!el || !rect || !node) {
      setState({ editingTextId: null });
      return;
    }
    const cs = getComputedStyle(el);
    const s: Record<string, string | number> = {
      position: 'absolute',
      left: rect.x,
      top: rect.y,
      minWidth: Math.max(4, rect.width),
      minHeight: rect.height,
      whiteSpace: 'pre-wrap',
      overflowWrap: 'break-word',
      outline: 'none',
      background: 'transparent',
      zIndex: 10,
      cursor: 'text',
      userSelect: 'text',
    };
    if (node.styles.width && node.styles.width !== 'fit-content' && node.styles.width !== 'max-content') s.width = rect.width;
    for (const k of COPIED) s[k] = (cs as unknown as Record<string, string>)[k]!;
    setStyle(s as CSSProperties);
    original.current = node;
  }, [id]);

  useEffect(() => {
    const el = ref.current;
    if (!id || !el || !style) return;
    const styles = fillEditor(el, original.current);
    filled.current = { html: el.innerHTML, styles };
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }, [id, style]);

  if (!id || !style) return null;

  const commit = () => {
    const el = ref.current;
    const editing = getState().editingTextId;
    if (!el || !editing) return;
    const before = original.current;
    const { text, runs, lists } = readEditor(el, filled.current.styles);
    const same = el.innerHTML === filled.current.html;
    setState({ editingTextId: null });
    if (!text.trim() && !before.textValue) {
      void command({ type: 'delete', nodeIds: [editing] });
      return;
    }
    if (same) return;
    const next = normalizeRuns(runs, before.styles);
    const rich = !!next.runs || Object.keys(next.hoist).length > 0;
    const as = (v: unknown) => JSON.stringify(v ?? null);
    if (text === before.textValue && !Object.keys(next.hoist).length && as(next.runs) === as(before.textRuns) && as(lists) === as(before.textLists)) return;
    void command({ type: 'setText', nodeId: editing, text, ...(rich ? { runs } : {}), ...(lists || before.textLists ? { lists: lists ?? [] } : {}) });
  };

  return (
    <>
      <style>{LIST_CSS}</style>
      <div
        ref={ref}
        className="op-text-editor"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        data-op-overlay-ui
        style={style}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={commit}
        onPaste={(e) => {
          // Pasted text takes the style where it lands; formatting from elsewhere is not kept.
          e.preventDefault();
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        }}
        onDrop={(e) => e.preventDefault()}
        onInput={(e) => {
          const { inputType, data } = e.nativeEvent as InputEvent;
          if (inputType === 'insertText' && data === ' ') listFromMarker(e.currentTarget);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          const el = e.currentTarget;
          const mod = e.metaKey || e.ctrlKey;
          // Keys that belong to the input method (choosing a word) are not ours.
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape' || (e.key === 'Enter' && mod)) {
            e.preventDefault();
            el.blur();
          } else if (e.key === 'Enter') {
            // A line of its own, so it can be a list item; Shift+Enter goes on with the same item.
            e.preventDefault();
            document.execCommand(e.shiftKey && inList(el) ? 'insertLineBreak' : 'insertParagraph');
          } else if (mod && e.shiftKey && !e.altKey && (e.code === 'Digit7' || e.code === 'Digit8')) {
            e.preventDefault();
            toggleList(el, e.code === 'Digit7' ? 'number' : 'bullet');
          } else if (e.key === 'Tab' && !mod && !e.altKey) {
            if (indentItem(el, e.shiftKey)) e.preventDefault();
          } else if (e.key === 'Backspace' && !mod && !e.altKey) {
            if (backspaceItem(el)) e.preventDefault();
          }
        }}
      />
    </>
  );
}
