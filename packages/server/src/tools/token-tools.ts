import {
  createToken,
  deleteToken,
  filterTokens,
  OpError,
  tokenCssName,
  tokenName,
  tokensToCss,
  tokenToJson,
  updateToken,
  type TokenRecord,
  type TokenType,
} from '@openpaper/core';
import { ToolError, type Call, type HandlerResult } from './context.ts';

function liveOf(call: Call) {
  if (!call.live) throw new ToolError('Open an OpenPaper file to use this tool.');
  return call.live;
}

export async function getTokens(call: Call): Promise<HandlerResult> {
  const d = liveOf(call).doc;
  const tokens = filterTokens(d.tokens, { types: call.args.types, namePattern: call.args.namePattern });
  const format = (call.args.format as string | undefined) ?? 'json';
  if (format === 'css') return { data: tokensToCss(tokens, ':root') };
  if (format === 'tailwind') return { data: tokensToCss(tokens, '@theme') };
  return { data: { tokens: tokens.map(tokenToJson) } };
}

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

export async function createTokens(call: Call): Promise<HandlerResult> {
  const live = liveOf(call);
  const entries = call.args.tokens as Array<{ type: TokenType; name: string; value: string | number }>;
  const results: Array<Record<string, unknown>> = [];
  live.transact(call.actor, 'create_tokens', (tx) => {
    for (const e of entries) {
      if (attempt(results, undefined, () => createToken(tx, e))) results.push({ name: tokenCssName({ name: tokenName(e.name) }), result: 'created' });
    }
  });
  return { data: { tokens: results, count: entries.length } };
}

export async function setTokens(call: Call): Promise<HandlerResult> {
  const live = liveOf(call);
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
}
