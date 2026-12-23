/** Finding and replacing text in layers. Pure. */
import type { NodeRecord, TextRun } from '@openpaper/core';

export interface TextQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
}

export function queryPattern(q: TextQuery): RegExp | null {
  if (!q.text) return null;
  const body = q.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Not \b: that knows only ASCII letters, so "é" would count as the end of a word.
  return new RegExp(q.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, q.matchCase ? 'gu' : 'giu');
}

export function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

/** A text layer's content with every match replaced; styled parts keep their style. Null when nothing matches. */
export function replaceInText(node: Pick<NodeRecord, 'textValue' | 'textRuns'>, pattern: RegExp, replacement: string): { text: string; runs?: TextRun[]; count: number } | null {
  const text = node.textValue ?? '';
  const matches = [...text.matchAll(pattern)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  if (!matches.length) return null;
  if (!node.textRuns?.length) return { text: text.replace(pattern, () => replacement), count: matches.length };
  // A match can run across styled parts: its replacement goes where it starts, the rest of it goes.
  let at = 0;
  const runs: TextRun[] = [];
  for (const run of node.textRuns) {
    let out = '';
    for (let i = 0; i < run.text.length; i++) {
      const pos = at + i;
      const m = matches.find((x) => pos >= x.from && pos < x.to);
      if (!m) out += run.text[i];
      else if (pos === m.from) out += replacement;
    }
    at += run.text.length;
    if (out) runs.push({ ...run, text: out });
  }
  return { text: runs.map((r) => r.text).join(''), runs, count: matches.length };
}
