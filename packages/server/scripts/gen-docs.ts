// Regenerate docs/mcp-tools.md from the tool definitions: `npx tsx packages/server/scripts/gen-docs.ts`
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolDocs } from '../src/tools/docs.ts';

writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../docs/mcp-tools.md'), toolDocs());
console.log('wrote docs/mcp-tools.md');
