import { describe, expect, it } from 'vitest';
import { createDocument } from '../model/document.ts';
import { Transaction } from '../model/transaction.ts';
import { createToken } from '../editing/tokens.ts';
import { applyDesignTokens, mergeDesignTokens, parseDesignTokens, tokenDrift } from './design-system.ts';

const tokensIn = (...texts: string[]) => mergeDesignTokens(texts.map(parseDesignTokens)).map((t) => `${t.type} ${t.name}: ${t.value}`);

describe('parseDesignTokens', () => {
  it('finds CSS variables in the middle of guidelines', () => {
    const text = `# Acme

Friendly and calm. Use --color-primary: it is the brand colour.

\`\`\`css
:root {
  --color-primary: #1f6feb; /* --color-old: #000000; */
  --font-sans: "Inter", sans-serif;
  --text-lg: 18px;
  --text-lg--line-height: 28px;
  --font-weight-bold: 700;
  --radius-md: 8px;
  --spacing-4: 1rem;
  --shadow-card: 0 1px 2px rgb(0 0 0 / 10%);
  --color-accent: var(--color-primary);
}
.dark { --color-primary: #58a6ff; }
\`\`\``;
    expect(tokensIn(text)).toEqual([
      'color --color-primary: #1f6feb',
      'color --color-accent: var(--color-primary)',
      'fontFamily --font-sans: "Inter", sans-serif',
      'fontSize --text-lg: 18px',
      'fontWeight --font-weight-bold: 700',
      'spacing --spacing-4: 1rem',
      'radius --radius-md: 8px',
    ]);
  });

  it('tells colours from numbers and words that happen to be hex digits', () => {
    expect(tokensIn('--z-index: 400; --verb: add; --text-muted: #666; --brand: oklch(62% 0.19 255); --edge: red')).toEqual([
      'color --text-muted: #666',
      'color --brand: oklch(62% 0.19 255)',
      'color --edge: red',
    ]);
  });

  it('reads W3C tokens, references included', () => {
    const json = {
      color: { $type: 'color', brand: { 500: { $value: '#ff5500' } }, link: { $value: '{color.brand.500}' } },
      radius: { md: { $type: 'dimension', $value: { value: 8, unit: 'px' } } },
      font: { body: { $type: 'fontFamily', $value: ['Inter', 'sans-serif'] } },
      shadow: { $type: 'shadow', card: { $value: { color: '#000', blur: '2px' } } },
    };
    const expected = ['color --color-brand-500: #ff5500', 'color --color-link: var(--color-brand-500)', 'fontFamily --font-body: Inter, sans-serif', 'radius --radius-md: 8px'];
    expect(tokensIn(JSON.stringify(json))).toEqual(expected);
    expect(tokensIn(`Our tokens:\n\n\`\`\`json\n${JSON.stringify(json, null, 2)}\n\`\`\`\n`)).toEqual(expected);
  });

  it("reads plain nested JSON, Tokens Studio's and get_tokens' own output", () => {
    expect(tokensIn('{"color":{"ink":"#111111"},"spacing":{"sm":"8px"},"apiKey":"sk-secret"}')).toEqual(['color --color-ink: #111111', 'spacing --spacing-sm: 8px']);
    expect(tokensIn('{"global":{"corner":{"value":"4","type":"borderRadius"}}}')).toEqual(['radius --global-corner: 4px']);
    expect(tokensIn('{"tokens":[{"name":"--color-ink","type":"color","value":"#111111"}]}')).toEqual(['color --color-ink: #111111']);
  });

  it('takes text with no tokens, and broken JSON, as just text', () => {
    expect(tokensIn('https://m3.material.io')).toEqual([]);
    expect(tokensIn('{ "color": ')).toEqual([]);
  });
});

describe('mergeDesignTokens', () => {
  it('lets later sources win, and an alias reach into an earlier one', () => {
    expect(tokensIn('--color-a: #aaaaaa; --color-b: #bbbbbb', '--color-b: #000000; --link: var(--color-a)')).toEqual([
      'color --color-a: #aaaaaa',
      'color --color-b: #000000',
      'color --link: var(--color-a)',
    ]);
  });

  it('leaves out aliases to nothing, and in circles', () => {
    expect(tokensIn('--color-a: var(--gone); --color-b: var(--color-a); --color-x: var(--color-y); --color-y: var(--color-x); --color-ok: #fff')).toEqual(['color --color-ok: #fff']);
  });
});

describe('applyDesignTokens', () => {
  it('adds and updates tokens, keeps the ones only the file has, and then has nothing left to do', () => {
    const tx = new Transaction(createDocument());
    createToken(tx, { type: 'color', name: '--color-primary', value: '#000000' });
    createToken(tx, { type: 'color', name: '--color-mine', value: '#123456' });
    createToken(tx, { type: 'spacing', name: '--spacing-1', value: '4px' });
    const system = mergeDesignTokens([parseDesignTokens('--color-primary: #ff5500; --color-bg: #ffffff; --spacing-1: 4px')]);

    expect(applyDesignTokens(tx, system)).toEqual({ missing: ['--color-bg'], different: ['--color-primary'] });
    const { doc } = tx.commit();
    expect(doc.tokens.map((t) => `${t.name}: ${t.value}`)).toEqual(['color-primary: #ff5500', 'color-mine: #123456', 'color-bg: #ffffff', 'spacing-1: 4px']);
    expect(new Set(doc.tokens.map((t) => t.id)).size).toBe(4);
    expect(tokenDrift(doc.tokens, system)).toEqual({ missing: [], different: [] });

    const again = new Transaction(doc);
    applyDesignTokens(again, system);
    expect(again.hasChanges).toBe(false);
  });
});
