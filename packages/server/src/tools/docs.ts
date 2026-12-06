import { MCP_PATH } from '@openpaper/core';
import { DEFAULT_PORT } from '../paths.ts';
import { commandName } from './command-line.ts';
import { mcpToolList, TOOLS } from './definitions.ts';
import { SERVER_INSTRUCTIONS } from './guides.ts';

type Schema = { type?: string; description?: string; enum?: string[]; anyOf?: Schema[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; const?: string; additionalProperties?: Schema | boolean; minimum?: number; maximum?: number; default?: unknown };

function typeOf(s: Schema | undefined): string {
  if (!s) return 'any';
  if (s.const !== undefined) return `"${s.const}"`;
  if (s.enum) return s.enum.map((e) => `"${e}"`).join(' \\| ');
  if (s.anyOf) return s.anyOf.map(typeOf).join(' \\| ');
  if (s.type === 'array') return `${typeOf(s.items)}[]`;
  if (s.type === 'object' && s.properties) {
    const req = new Set(s.required ?? []);
    return `{ ${Object.entries(s.properties)
      .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${typeOf(v)}`)
      .join(', ')} }`;
  }
  if (s.type === 'object' && s.additionalProperties && typeof s.additionalProperties === 'object') return `Record<string, ${typeOf(s.additionalProperties)}>`;
  return s.type ?? 'any';
}

/** docs/mcp-tools.md: every tool's definition, as agents see it. */
export function toolDocs(): string {
  const tools = mcpToolList();
  let md = `# OpenPaper MCP tools

OpenPaper exposes ${tools.length} tools: Paper's MCP tools (same names, parameters and response shapes), then OpenPaper's own, marked "OpenPaper extension".
Generated from the tool definitions in \`packages/server/src/tools/\` (\`npx tsx packages/server/scripts/gen-docs.ts\`) — do not edit by hand.

- **Streamable HTTP:** \`http://127.0.0.1:${DEFAULT_PORT}${MCP_PATH}\` (while OpenPaper is running)
- **stdio:** \`openpaper mcp\` (starts OpenPaper in the background when needed)
- **Command line:** every tool is also an \`openpaper\` command, named under each heading below (\`openpaper get-screenshot --file-id … --node-id …\`). Parameters become flags (\`nodeId\` → \`--node-id\`); \`openpaper <tool> --help\` lists them and \`openpaper tools\` lists the commands.

Every file-scoped tool returns a first text item \`{"file":{"id","name"},"contentHash":{"tokens"}}\` followed by the result.

## Server instructions

\`\`\`text
${SERVER_INSTRUCTIONS}
\`\`\`

`;

  for (const def of TOOLS) {
  const tool = tools.find((t) => t.name === def.name)!;
  const schema = tool.inputSchema as Schema;
  const req = new Set(schema.required ?? []);
  const hints = Object.entries(def.annotations)
    .filter(([, v]) => v)
    .map(([k]) => k.replace(/Hint$/, ''))
    .join(', ');
  md += `## \`${def.name}\`\n\n_${def.scope === 'app' ? 'App-level' : def.scope === 'file' ? 'File-scoped' : 'File-scoped (fileId optional)'}${hints ? ` · ${hints}` : ''}_ · \`openpaper ${commandName(def.name)}\`\n\n${def.description}\n\n`;
  const props = Object.entries(schema.properties ?? {});
  if (props.length) {
    md += '| Parameter | Type | Required | Description |\n|---|---|---|---|\n';
    for (const [name, p] of props) {
      const desc = (p.description ?? '').replace(/\n/g, ' ').replace(/\|/g, '\\|');
      md += `| \`${name}\` | ${typeOf(p).replace(/\|(?! )/g, '\\|')} | ${req.has(name) ? 'yes' : ''} | ${desc} |\n`;
    }
    md += '\n';
  }
}
  return md;
}
