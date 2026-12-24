import type { StyleMap } from '../styles/css.ts';
import type { NodeRecord, TextList, TextListLine, TextRun } from './types.ts';

/** How deep lists can go inside each other. */
const MAX_LEVEL = 8;

/** Marker of each level: numbers, letters, roman numerals, then again. Bullets look the same everywhere. */
const NUMBER_STYLES = ['decimal', 'lower-alpha', 'lower-roman'];

/** CSS of the <ul> / <ol> element of a list. */
export function listStyle(type: TextList, level: number): StyleMap {
  return {
    margin: '0',
    paddingInlineStart: type === 'number' ? '2em' : '1.5em',
    listStyleType: type === 'number' ? NUMBER_STYLES[level % NUMBER_STYLES.length]! : 'disc',
  };
}

export function textLineCount(text: string): number {
  return text.split('\n').length;
}

export function cloneLists(lists: ReadonlyArray<TextListLine | null>): Array<TextListLine | null> {
  return lists.map((l) => l && { ...l });
}

/**
 * List lines as they are stored: one per line of the text; an item is at most one level deeper than the item above;
 * a continued line belongs to the item above. `undefined` when no line is in a list.
 */
export function normalizeLists(
  input: ReadonlyArray<TextListLine | null | undefined> | null | undefined,
  text: string
): Array<TextListLine | null> | undefined {
  if (!text || !input?.some(Boolean)) return undefined;
  const out: Array<TextListLine | null> = [];
  for (let i = 0; i < textLineCount(text); i++) {
    const line = input[i];
    const above = out[i - 1];
    if (!line) out.push(null);
    else if (line.continued && above) out.push({ ...above, continued: true });
    else {
      const level = Math.min(MAX_LEVEL, above ? (above.level ?? 0) + 1 : 0, Math.max(0, Math.floor(Number(line.level) || 0)));
      out.push({ type: line.type === 'number' ? 'number' : 'bullet', ...(level ? { level } : {}) });
    }
  }
  return out.some(Boolean) ? out : undefined;
}

/** The lists of a text that is replaced by another: each line stays what it was, and lines added at the end go on like the last one. */
export function carryLists(lists: ReadonlyArray<TextListLine | null> | undefined, text: string): Array<TextListLine | null> | undefined {
  if (!lists) return undefined;
  const end = lists[lists.length - 1];
  const last = end ? { type: end.type, level: end.level } : null;
  return normalizeLists(
    Array.from({ length: textLineCount(text) }, (_, i) => (i < lists.length ? lists[i] : last)),
    text
  );
}

/** Every line as an item of a list (blank lines stay blank), or none of them. Items keep their level. */
export function listAll(node: Pick<NodeRecord, 'textValue' | 'textLists'>, type: TextList | null): Array<TextListLine | null> | undefined {
  const text = node.textValue ?? '';
  if (!type) return undefined;
  return normalizeLists(
    text.split('\n').map((line, i) => {
      const now = node.textLists?.[i];
      return now ? { ...now, type } : line.trim() ? { type } : null;
    }),
    text
  );
}

/** The kind of list a whole text is (blank lines aside), if it is one. */
export function listKind(node: Pick<NodeRecord, 'textValue' | 'textLists'>): TextList | null {
  let kind: TextList | null = null;
  for (const [i, line] of (node.textValue ?? '').split('\n').entries()) {
    const type = node.textLists?.[i]?.type;
    if (!type && !line.trim()) continue;
    if (!type || (kind && kind !== type)) return null;
    kind = type;
  }
  return kind;
}

/** Part of a line with one style (empty = the layer's own). */
export interface TextPart {
  text: string;
  style: StyleMap;
}

/** The lines of a text, each with its styled parts. */
export function textLines(text: string, runs?: readonly TextRun[]): TextPart[][] {
  const lines: TextPart[][] = [[]];
  for (const run of runs?.length ? runs : [{ text } as TextRun]) {
    run.text.split('\n').forEach((part, i) => {
      if (i) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ text: part, style: { ...run.styles } });
    });
  }
  return lines;
}

export interface TextItem {
  /** The item's own lines: one, and those that continue it. */
  lines: TextPart[][];
  /** Lists inside the item. */
  lists: TextListBlock[];
}

export interface TextListBlock {
  kind: 'list';
  type: TextList;
  level: number;
  items: TextItem[];
}

/** What a text with lists is made of, from top to bottom: plain lines and lists. */
export type TextBlock = { kind: 'line'; parts: TextPart[] } | TextListBlock;

export function blocksOf(lines: readonly TextPart[][], lists: ReadonlyArray<TextListLine | null>): TextBlock[] {
  const out: TextBlock[] = [];
  /** The lists around the current line, outermost first. */
  let open: TextListBlock[] = [];
  lines.forEach((parts, i) => {
    const line = lists[i];
    if (!line) {
      open = [];
      out.push({ kind: 'line', parts });
      return;
    }
    const around = open[open.length - 1];
    if (line.continued && around) {
      around.items[around.items.length - 1]!.lines.push(parts);
      return;
    }
    const level = Math.min(line.level ?? 0, open.length);
    open = open.slice(0, level + 1);
    if (open[level]?.type !== line.type) {
      open = open.slice(0, level);
      const list: TextListBlock = { kind: 'list', type: line.type, level, items: [] };
      if (level) {
        const { items } = open[level - 1]!;
        items[items.length - 1]!.lists.push(list);
      } else out.push(list);
      open.push(list);
    }
    open[level]!.items.push({ lines: [parts], lists: [] });
  });
  return out;
}

/** The blocks of a Text layer that has lists; `undefined` for ordinary text. */
export function textBlocks(node: Pick<NodeRecord, 'textValue' | 'textRuns' | 'textLists'>): TextBlock[] | undefined {
  const lists = normalizeLists(node.textLists, node.textValue ?? '');
  return lists && blocksOf(textLines(node.textValue ?? '', node.textRuns), lists);
}
