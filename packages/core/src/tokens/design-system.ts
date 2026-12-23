import { parse as parseColor } from 'culori';
import { insertToken, parseTokenValue } from '../editing/tokens.ts';
import { nextTokenId } from '../model/ids.ts';
import type { Transaction } from '../model/transaction.ts';
import type { TokenRecord, TokenType } from '../model/types.ts';
import { isTokenType, orderedTokens, tokenCssName } from './tokens.ts';

/**
 * Design systems: what a file, or every file in a folder, should follow. One is free text (guidelines, links,
 * tokens as CSS variables or JSON) and may be linked to a document on disk or to another OpenPaper file. Agents
 * read all of it; the tokens found in it can also be put into a file, where layers use them as CSS variables.
 */

/** Longest text a design system holds, and the most of a linked document that is handed to an agent. */
export const MAX_DESIGN_SYSTEM_TEXT = 100_000;

export type DesignSystemLink = { kind: 'file'; fileId: string } | { kind: 'document'; path: string };

/** The design system set on one file or folder. */
export interface DesignSystem {
  text: string;
  link?: DesignSystemLink;
  /** Doesn't also follow the design systems of the folders it is in. */
  ownOnly?: boolean;
}

/** A token as written in a design system. `type` is null until an alias's target tells it. */
export interface TokenDraft {
  /** CSS variable name, `--` included. */
  name: string;
  type: TokenType | null;
  value: string;
}

export interface DesignToken extends TokenDraft {
  type: TokenType;
}

/** One place the design system of a file or folder comes from. Later sources win over earlier ones. */
export interface DesignSystemSource {
  /** The file or folder it is set on. */
  on: { id: string; name: string; type: 'file' | 'folder' };
  kind: 'text' | 'document' | 'file';
  /** The linked document's or file's name (its text: the name of what it is set on). */
  name: string;
  path?: string;
  fileId?: string;
  text?: string;
  /** The text was longer than agents are given. */
  truncated?: boolean;
  tokenCount: number;
  /** Why a link can't be read right now. */
  error?: string;
}

/** `designSystem.get`: a file's or folder's own design system and everything it follows. */
export interface DesignSystemInfo {
  /** What is set on it (null: nothing). */
  own: DesignSystem | null;
  /** The nearest folder around it that has a design system. */
  inherits: { id: string; name: string } | null;
  sources: DesignSystemSource[];
  tokens: DesignToken[];
  /** Files: tokens it doesn't have yet, or has with another value. */
  drift: TokenDrift;
  /** Folders: how many files are inside, at any depth. */
  fileCount: number;
}

export interface TokenDrift {
  missing: string[];
  different: string[];
}

const ALIAS = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/;
const SIZE = /^-?\d*\.?\d+(px|rem|em|%|vw|vh|ch)?$/i;

/** A colour as people write one. (The colour parser alone also takes bare hex digits, so `400` or `add`.) */
function isColor(value: string): boolean {
  return /^#|^[a-z-]+\(/i.test(value) || (/^[a-z]+$/i.test(value) && !/^[0-9a-f]{3,8}$/i.test(value)) ? !!parseColor(value) : false;
}

/** What a name says its value is. The first match wins, so `font-weight` comes before `font`. */
const NAME_TYPES: ReadonlyArray<[RegExp, TokenType]> = [
  [/font-?weight|^weight/, 'fontWeight'],
  [/font-?size|^text-|^fs-/, 'fontSize'],
  [/tracking|letter-?spacing/, 'letterSpacing'],
  [/leading|line-?height/, 'lineHeight'],
  [/radius|radii|rounded/, 'radius'],
  [/spacing|^space|^gap/, 'spacing'],
  [/breakpoint|^screen/, 'breakpoint'],
  [/^container/, 'container'],
  [/opacity/, 'opacity'],
  [/^font|typeface/, 'fontFamily'],
];

/** The kind of token a CSS variable is, from its value and then its name. Null when it isn't one OpenPaper has. */
function inferType(name: string, value: string): TokenType | null {
  if (isColor(value)) return 'color';
  const bare = name.replace(/^-+/, '').toLowerCase();
  const type = NAME_TYPES.find(([re]) => re.test(bare))?.[1] ?? null;
  // A font family is words and a size is a number: a name can't make one the other.
  if (type === 'fontFamily') return SIZE.test(value) ? null : type;
  return type && SIZE.test(value) ? type : null;
}

function draft(name: string, value: string, type?: TokenType | null): TokenDraft | null {
  const clean = value.trim();
  const css = tokenCssName({ name });
  if (css === '--' || !clean) return null;
  if (ALIAS.test(clean)) return { name: css, type: type ?? null, value: clean };
  const kind = type ?? inferType(css, clean);
  return kind && { name: css, type: kind, value: clean };
}

const CSS_VARIABLE = /(?<![\w-])--([A-Za-z0-9_-]+)\s*:\s*([^;{}\n]+)/g;

function fromCss(text: string): TokenDraft[] {
  const out: TokenDraft[] = [];
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(CSS_VARIABLE)) {
    // `--text-lg--line-height` belongs to `--text-lg` in Tailwind; it isn't a variable of its own.
    if (m[1]!.includes('--')) continue;
    const token = draft(m[1]!, m[2]!);
    if (token) out.push(token);
  }
  return out;
}

/** Type names of the W3C format and Tokens Studio, where they differ from OpenPaper's. */
const JSON_TYPES: Readonly<Record<string, TokenType>> = {
  fontFamilies: 'fontFamily',
  fontSizes: 'fontSize',
  fontWeights: 'fontWeight',
  lineHeights: 'lineHeight',
  borderRadius: 'radius',
};

/** Tokens JSON: the W3C format, Tokens Studio, what get_tokens returns, or plain nested names and values. */
function fromJson(json: unknown): TokenDraft[] {
  const out: TokenDraft[] = [];
  const add = (path: string[], raw: unknown, type: unknown) => {
    const list = Array.isArray(raw) && raw.every((v) => typeof v === 'string') ? raw.join(', ') : raw;
    // The W3C format also writes sizes as { value, unit }.
    const size = raw as { value?: unknown; unit?: unknown } | null;
    const text = size && typeof size === 'object' && typeof size.value === 'number' && typeof size.unit === 'string' ? `${size.value}${size.unit}` : list;
    if (typeof text !== 'string' && typeof text !== 'number') return;
    const known = typeof type === 'string' ? (JSON_TYPES[type] ?? (isTokenType(type) ? type : null)) : null;
    // `{color.brand.500}` refers to another token by its path.
    const value = String(text).replace(/^\{([^{}]+)\}$/, (_, ref: string) => `var(${tokenCssName({ name: ref })})`);
    const token = draft(path.join('-'), value, known);
    if (token) out.push(token);
  };
  const walk = (node: unknown, path: string[], type: unknown) => {
    if (path.length > 12) return;
    if (node === null || typeof node !== 'object') return add(path, node, type);
    const o = node as Record<string, unknown>;
    if (Array.isArray(node)) {
      for (const t of node) if (t && typeof t === 'object' && 'name' in t && 'value' in t) add([String(t.name)], t.value, (t as { type?: unknown }).type);
      return;
    }
    const own = o.$type ?? type;
    if ('$value' in o) return add(path, o.$value, own);
    if ('value' in o && typeof o.value !== 'object') return add(path, o.value, o.type ?? own);
    for (const [key, child] of Object.entries(o)) if (!key.startsWith('$')) walk(child, [...path, key], own);
  };
  walk(json, [], undefined);
  return out;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The tokens in a design system's text: CSS variables anywhere in it, and JSON (all of it, or fenced blocks of
 * it). A name defined twice keeps its first value, so a stylesheet's `:root` wins over its dark theme.
 */
export function parseDesignTokens(text: string): TokenDraft[] {
  const drafts: TokenDraft[] = [];
  const whole = /^\s*[[{]/.test(text) ? parseJson(text) : undefined;
  if (whole !== undefined) drafts.push(...fromJson(whole));
  else {
    const prose = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (block, code: string) => {
      const json = /^\s*[[{]/.test(code) ? parseJson(code) : undefined;
      if (json === undefined) return block;
      drafts.push(...fromJson(json));
      return '';
    });
    drafts.push(...fromCss(prose));
  }
  const first = new Map<string, TokenDraft>();
  for (const t of drafts) if (!first.has(t.name)) first.set(t.name, t);
  return [...first.values()];
}

/**
 * One set of tokens out of several sources, the later ones winning. Aliases take their target's type, and
 * tokens that can't be used (a value of the wrong kind, an alias to nothing) are left out.
 */
export function mergeDesignTokens(sources: ReadonlyArray<readonly TokenDraft[]>): DesignToken[] {
  const byName = new Map<string, TokenDraft>();
  for (const list of sources) for (const t of list) byName.set(t.name, t);
  const typeOf = (t: TokenDraft): TokenType | null => {
    let cursor: TokenDraft | undefined = t;
    for (let i = 0; cursor && i < 16; i++) {
      if (cursor.type) return cursor.type;
      cursor = byName.get(ALIAS.exec(cursor.value)?.[1] ?? '');
    }
    return null;
  };
  let records: TokenRecord[] = [];
  for (const t of byName.values()) {
    const type = typeOf(t);
    if (type) records.push({ id: t.name, type, name: t.name, value: t.value });
  }
  // Leaving one out can strand the aliases that point at it: go on until every one left is usable.
  for (;;) {
    const kept = records.flatMap((t) => {
      try {
        return [{ ...t, value: parseTokenValue(t.type, t.value, records, t.name) }];
      } catch {
        return [];
      }
    });
    const settled = kept.length === records.length;
    records = kept;
    if (settled) break;
  }
  return orderedTokens(records).map(({ name, type, value }) => ({ name, type, value }));
}

/** How a file's tokens differ from its design system's. Tokens only the file has are its own business. */
export function tokenDrift(tokens: readonly TokenRecord[], system: readonly DesignToken[]): TokenDrift {
  const byName = new Map(tokens.map((t) => [tokenCssName(t), t]));
  const drift: TokenDrift = { missing: [], different: [] };
  for (const t of system) {
    const mine = byName.get(t.name);
    if (!mine) drift.missing.push(t.name);
    else if (mine.type !== t.type || mine.value !== t.value) drift.different.push(t.name);
  }
  return drift;
}

/** Give a file its design system's tokens: add the ones it lacks, and update the ones that differ. */
export function applyDesignTokens(tx: Transaction, system: readonly DesignToken[]): TokenDrift {
  const drift = tokenDrift(tx.getTokens(), system);
  const changed = new Set([...drift.missing, ...drift.different]);
  if (!changed.size) return drift;
  let tokens = [...tx.getTokens()];
  for (const { name, type, value } of system) {
    if (!changed.has(name)) continue;
    const at = tokens.findIndex((t) => tokenCssName(t) === name);
    if (at < 0) tokens = insertToken(tokens, { id: nextTokenId(tokens), type, name: name.slice(2), value });
    else tokens[at] = { ...tokens[at]!, type, value };
  }
  tx.setTokens(tokens);
  return drift;
}
