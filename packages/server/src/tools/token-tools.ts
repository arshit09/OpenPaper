import {
  createToken,
  deleteToken,
  filterTokens,
  OpError,
  TOKEN_TYPES,
  tokenCssName,
  tokenName,
  tokensToCss,
  tokenToJson,
  updateToken,
  type TokenRecord,
  type TokenType,
} from '@openpaper/core';
import { z } from 'zod';
import { count, defineTool } from './tool.ts';
import { styleValue } from './params.ts';

const tokenTypeParam = z.enum(TOKEN_TYPES as readonly [TokenType, ...TokenType[]]);
const cssNameParam = z.string().regex(/^--[a-zA-Z0-9_-]+$/);

export const getTokens = defineTool({
  name: 'get_tokens',
  scope: 'file',
  annotations: { readOnlyHint: true },
  description: "List the file's design tokens (colors, spacing, typography, …).",
  input: z.object({
    types: z.array(tokenTypeParam).optional().describe('Only these token types. Omit for all.'),
    namePattern: z
      .string()
      .optional()
      .describe('Case-insensitive glob over the full CSS variable name, "*" as wildcard: "--color-primary", "--color-*", "*-500", "*brand*".'),
    format: z
      .enum(['json', 'css', 'tailwind'])
      .optional()
      .describe('"json" (default) structured tokens; "css" a :root { … } stylesheet; "tailwind" a Tailwind v4 @theme { … } block.'),
  }),
  async run(call) {
    const d = call.live.doc;
    const tokens = filterTokens(d.tokens, { types: call.args.types, namePattern: call.args.namePattern });
    const format = (call.args.format as string | undefined) ?? 'json';
    if (format === 'css') return { data: tokensToCss(tokens, ':root') };
    if (format === 'tailwind') return { data: tokensToCss(tokens, '@theme') };
    return { data: { tokens: tokens.map(tokenToJson) } };
  },
});

/** Run one token's edit; its OpError becomes that token's error result. */
function attempt(results: Array<Record<string, unknown>>, name: string | undefined, edit: () => void): boolean {
  try {
    edit();
    return true;
  } catch (error) {
    if (!(error instanceof OpError)) throw error;
    results.push({ ...(name ? { name } : {}), result: 'error', message: error.message });
    return false;
  }
}

export const createTokens = defineTool({
  name: 'create_tokens',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    'Adds design tokens. Give each one a type, a name — the complete CSS custom property, such as "--color-primary" — and a value; a value of var(--another-token) makes it an alias. The result has one entry per token: { name, result: "created" } or { name, result: "error", message }. Tokens keep the order you create them in, so add semantic colors (neutrals, then primary, secondary and accent) before raw palette colors, and type sizes from small to large.',
  input: z.object({
    tokens: z
      .array(z.object({ type: tokenTypeParam, name: cssNameParam, value: styleValue }))
      .min(1)
      .describe('Tokens to create. Duplicate names are allowed but discouraged.'),
  }),
  summarize: (a) => `Created ${count(a.tokens)} token(s)`,
  async run(call) {
    const live = call.live;
    const entries = call.args.tokens as Array<{ type: TokenType; name: string; value: string | number }>;
    const results: Array<Record<string, unknown>> = [];
    live.transact(call.actor, 'create_tokens', (tx) => {
      for (const e of entries) {
        if (attempt(results, undefined, () => createToken(tx, e))) results.push({ name: tokenCssName({ name: tokenName(e.name) }), result: 'created' });
      }
    });
    return { data: { tokens: results, count: entries.length } };
  },
});

export const setTokens = defineTool({
  name: 'set_tokens',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: `Changes or removes existing tokens, identified by their complete CSS variable name. Every entry needs name; newName, value and delete are optional.
- Rename: set newName.
- Change the value: set value (var(--other-token) makes an alias).
- Delete: set delete: true.
Returns one result per entry; per-entry errors are reported in the results.`,
  input: z.object({
    tokens: z
      .array(z.object({ name: cssNameParam, newName: cssNameParam.optional(), value: styleValue.optional(), delete: z.boolean().optional() }))
      .min(1)
      .describe('Token edits, applied in order.'),
  }),
  summarize: (a) => `Updated ${count(a.tokens)} token(s)`,
  async run(call) {
    const live = call.live;
    const entries = call.args.tokens as Array<{ name: string; newName?: string; value?: string | number; delete?: boolean }>;
    const results: Array<Record<string, unknown>> = [];
    live.transact(call.actor, 'set_tokens', (tx) => {
      for (const e of entries) {
        if (e.delete) {
          if (attempt(results, e.name, () => deleteToken(tx, e.name))) results.push({ name: e.name, result: 'deleted' });
          continue;
        }
        let updated: TokenRecord | undefined;
        if (attempt(results, e.name, () => (updated = updateToken(tx, e.name, { value: e.value, newName: e.newName })))) {
          results.push({ name: tokenCssName(updated!), result: 'updated' });
        }
      }
    });
    return { data: { tokens: results, count: entries.length } };
  },
});
