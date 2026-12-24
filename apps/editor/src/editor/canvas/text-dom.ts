/** Text and its lists as the editable DOM of the text editor, and back. Lists are edited by the browser's own commands. */
import {
  blocksOf,
  inlineRunStyles,
  listStyle,
  parseInlineStyle,
  runsText,
  styleMapToCss,
  textLines,
  type NodeRecord,
  type StyleMap,
  type TextBlock,
  type TextList,
  type TextListLine,
  type TextPart,
  type TextRun,
} from '@openpaper/core';

export type RichText = Pick<NodeRecord, 'textValue' | 'textRuns' | 'textLists'>;

/** Lists look the same while they are edited, also the ones the browser makes. */
export const LIST_CSS = Array.from({ length: 10 }, (_, level) =>
  (['bullet', 'number'] as const).map((type) => {
    const tag = type === 'number' ? 'ol' : 'ul';
    return `.op-text-editor ${':is(ul, ol) '.repeat(level)}${tag} { ${styleMapToCss(listStyle(type, level))} }`;
  })
)
  .flat()
  .join('\n');

/**
 * Fill the editor: a block per line, so that every line can become a list item. Styled parts are spans tagged with
 * their index in the returned styles.
 */
export function fillEditor(root: HTMLElement, content: RichText): StyleMap[] {
  const styles: StyleMap[] = [];
  const make = (tag: string, ...children: Node[]) => {
    const el = document.createElement(tag);
    el.append(...children);
    return el;
  };
  const inline = (parts: readonly TextPart[]): Node[] =>
    parts.map((p) => {
      if (!Object.keys(p.style).length) return document.createTextNode(p.text);
      const span = make('span', document.createTextNode(p.text));
      span.style.cssText = styleMapToCss(p.style);
      span.dataset.run = String(styles.push(p.style) - 1);
      // As the browser wrote it: a span whose style changes while editing is read back from the DOM.
      span.dataset.css = span.style.cssText;
      return span;
    });
  const lines = (all: ReadonlyArray<readonly TextPart[]>): Node[] =>
    all.flatMap((parts, i) => [...inline(parts), ...(i < all.length - 1 || !parts.length ? [make('br')] : [])]);
  const block = (b: TextBlock): Node =>
    b.kind === 'line'
      ? make('div', ...lines([b.parts]))
      : make(b.type === 'number' ? 'ol' : 'ul', ...b.items.map((item) => make('li', ...lines(item.lines), ...item.lists.map(block))));

  const text = textLines(content.textValue ?? '', content.textRuns);
  if (text.length === 1 && !content.textLists) root.replaceChildren(...inline(text[0]!));
  else root.replaceChildren(...blocksOf(text, content.textLists ?? []).map(block));
  return styles;
}

/**
 * The edited content. Spans we made keep their run's exact styles (tokens included), even when the browser splits
 * them; formatting added while editing (Ctrl+B, …) is read from the DOM.
 */
export function readEditor(root: HTMLElement, source: readonly StyleMap[]): { text: string; runs: TextRun[]; lists?: Array<TextListLine | null> } {
  interface Item {
    list: TextListLine;
    started: boolean;
  }
  const lines: Array<{ runs: TextRun[]; list: TextListLine | null }> = [];
  let open: { runs: TextRun[] } | null = null;
  const line = (item: Item | null) => {
    if (!open) {
      const added = { runs: [], list: item && (item.started ? { ...item.list, continued: true as const } : item.list) };
      if (item) item.started = true;
      lines.push(added);
      open = added;
    }
    return open;
  };
  // A break ends the line it is on; so does the edge of a block.
  const end = () => {
    open = null;
  };
  const walk = (node: Node, styles: StyleMap, item: Item | null, depth: number, type: TextList) => {
    if (node.nodeType === Node.TEXT_NODE) {
      (node.textContent ?? '').split('\n').forEach((part, i) => {
        if (i) {
          line(item);
          end();
        }
        if (part) line(item).runs.push({ text: part, styles });
      });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') {
      line(item);
      end();
      return;
    }
    const known = node.dataset.run !== undefined && node.style.cssText === node.dataset.css ? source[Number(node.dataset.run)] : undefined;
    const next = known ? { ...styles, ...known } : inlineRunStyles(tag, parseInlineStyle(node.getAttribute('style')), styles);
    const list = tag === 'ul' || tag === 'ol';
    const block = list || tag === 'li' || tag === 'div' || tag === 'p';
    if (block) end();
    const inside = tag === 'li' && depth ? { list: { type, ...(depth > 1 ? { level: depth - 1 } : {}) }, started: false } : item;
    node.childNodes.forEach((c) => walk(c, next, inside, list ? depth + 1 : depth, list ? (tag === 'ol' ? 'number' : 'bullet') : type));
    if (inside && inside !== item && !inside.started) line(inside);
    if (block) end();
  };
  root.childNodes.forEach((c) => walk(c, {}, null, 0, 'bullet'));

  const runs: TextRun[] = [];
  lines.forEach((l, i) => {
    if (i) runs.push({ text: '\n', styles: { ...runs[runs.length - 1]?.styles } });
    runs.push(...l.runs);
  });
  return { text: runsText(runs), runs, ...(lines.some((l) => l.list) ? { lists: lines.map((l) => l.list) } : {}) };
}

// ---- list keys -------------------------------------------------------------------

const isBlock = (n: Node | null) => n instanceof HTMLElement && /^(DIV|P|LI|UL|OL)$/.test(n.tagName);

function caret(): { node: Node; offset: number } | null {
  const sel = window.getSelection();
  return sel?.focusNode && sel.isCollapsed ? { node: sel.focusNode, offset: sel.focusOffset } : null;
}

/** What is on the caret's line before the caret. */
function textBefore(root: HTMLElement, at: { node: Node; offset: number }): string {
  const own = at.node instanceof Text ? at.node.data.slice(0, at.offset) : '';
  if (own.includes('\n')) return own.slice(own.lastIndexOf('\n') + 1);
  let text = own;
  let node: Node = at.node;
  let prev: Node | null = at.node instanceof Text ? node.previousSibling : (node.childNodes[at.offset - 1] ?? null);
  for (;;) {
    for (; prev; prev = prev.previousSibling) {
      const content = prev.textContent ?? '';
      if (content.includes('\n')) return content.slice(content.lastIndexOf('\n') + 1) + text;
      if (prev.nodeName === 'BR' || isBlock(prev) || (prev instanceof HTMLElement && prev.querySelector('br, div, p, li'))) return text;
      text = content + text;
    }
    if (node === root || isBlock(node)) return text;
    node = node.parentNode!;
    if (node === root || isBlock(node)) return text;
    prev = node.previousSibling;
  }
}

function itemAt(root: HTMLElement, node: Node | null | undefined): HTMLElement | null {
  const el = node instanceof HTMLElement ? node : node?.parentElement;
  const li = el?.closest('li');
  return li && root.contains(li) ? li : null;
}

export const inList = (root: HTMLElement) => !!itemAt(root, window.getSelection()?.focusNode);

/** Make the lines of the selection a list, or plain lines again. */
export function toggleList(root: HTMLElement, type: TextList): void {
  const at = caret();
  let left = at ? textBefore(root, at).length : 0;
  document.execCommand(type === 'number' ? 'insertOrderedList' : 'insertUnorderedList');
  // Chrome puts the caret at the start of the line: back to where it was.
  const now = left ? caret() : null;
  if (!now || textBefore(root, now)) return;
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  texts.currentNode = now.node;
  let node = now.node instanceof Text ? now.node : (texts.nextNode() as Text | null);
  for (; node && left > node.length; node = texts.nextNode() as Text | null) left -= node.length;
  if (node) window.getSelection()?.collapse(node, left);
}

/** Tab / Shift+Tab: the selected items one level deeper or back. False outside a list. */
export function indentItem(root: HTMLElement, out: boolean): boolean {
  const sel = window.getSelection();
  const li = sel?.rangeCount ? itemAt(root, sel.getRangeAt(0).startContainer) : null;
  if (!li) return false;
  let depth = 0;
  for (let el = li.parentElement; el && el !== root; el = el.parentElement) if (/^[UO]L$/.test(el.tagName)) depth++;
  // An item can be one level deeper than the item above it at most.
  if (out ? depth > 1 : li.previousElementSibling) document.execCommand(out ? 'outdent' : 'indent');
  return true;
}

/** Backspace right at the start of an item takes it out of its list (or back a level) instead of joining it to the line above. */
export function backspaceItem(root: HTMLElement): boolean {
  const at = caret();
  const li = at && itemAt(root, at.node);
  if (!at || !li || textBefore(root, at) !== '') return false;
  const before = document.createRange();
  before.setStart(li, 0);
  before.setEnd(at.node, at.offset);
  if (before.toString() || before.cloneContents().querySelector('br')) return false;
  document.execCommand('outdent');
  return true;
}

/** After a space: "- ", "* " or "1. " at the start of a line begins a list. */
export function listFromMarker(root: HTMLElement): void {
  const at = caret();
  if (!at || !(at.node instanceof Text) || itemAt(root, at.node)) return;
  const typed = textBefore(root, at);
  const type: TextList | null = /^[-*•][ \u00a0]$/.test(typed) ? 'bullet' : /^1[.)][ \u00a0]$/.test(typed) ? 'number' : null;
  if (!type || at.offset < typed.length) return;
  window.getSelection()?.setBaseAndExtent(at.node, at.offset - typed.length, at.node, at.offset);
  // Not `delete`: that would be one undo step with the typing.
  document.execCommand('insertHTML', false, '');
  toggleList(root, type);
}
