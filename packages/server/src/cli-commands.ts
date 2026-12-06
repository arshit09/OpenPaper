/**
 * The `openpaper` command's own commands. Any other name is a design tool (see tools/command-line.ts); this list lives
 * apart from the tools so `openpaper mcp` and the other commands don't load every tool to tell them apart.
 * `uninstall` belongs to the installed command's wrapper script, so no tool may take that name either.
 */
export const CLI_COMMANDS: ReadonlySet<string> = new Set([
  'start',
  'serve',
  'mcp',
  'install',
  'disconnect',
  'status',
  'stop',
  'doctor',
  'help',
  'tools',
  'uninstall',
]);
