import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toolDocs } from '../src/tools/docs.ts';

describe('docs/mcp-tools.md', () => {
  it('matches the tool definitions (regenerate with: npx tsx packages/server/scripts/gen-docs.ts)', () => {
    const file = readFileSync(join(import.meta.dirname, '../../../docs/mcp-tools.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(file).toBe(toolDocs());
  });
});
