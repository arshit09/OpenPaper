#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { CLI_COMMANDS } from './cli-commands.ts';
import { HARNESSES, installHarness, isHarnessId, uninstallHarness } from './harness.ts';
import { MCP_PATH, SHUTDOWN_PATH } from '@openpaper/core';
import { DEFAULT_PORT, resolvePaths } from './paths.ts';
import { findBrowserExecutable } from './render/browser-path.ts';
import { ensureServer, findRunningServer, readServerInfo } from './server-info.ts';
import { VERSION } from './version.ts';

const HELP = `OpenPaper ${VERSION} — open-source, AI-first design canvas with a Paper-compatible MCP server

Usage: openpaper <command> [options]
       openpaper <tool> [--parameter value ...]

Commands:
  start                 Start the server in the background (if needed) and open the editor
  serve                 Run the server in the foreground
  mcp                   MCP stdio relay for agent harnesses (starts the server when needed)
  install <agent...>    Add OpenPaper to an agent's MCP config (or --all)
  disconnect <agent...> Take OpenPaper back out of an agent's MCP config (or --all)
  status                Show whether the server is running
  stop                  Stop the running server
  doctor                Check your setup
  tools                 List the design tools: everything agents can do over MCP, as commands
  <tool>                Run one, such as \`openpaper list-resources\`; \`openpaper <tool> --help\` shows its
                        parameters. It starts the server in the background when needed.

Options:
  --port <n>            Server port (default ${DEFAULT_PORT})
  --no-open             Don't open the browser
  --dev                 Development mode (editor served by Vite on :5173)
  -v, --version         Print version
  -h, --help            Show help

Agents for install and disconnect: ${Object.keys(HARNESSES).join(', ')}
`;

interface Args {
  command: string | undefined;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h') flags.help = true;
    else if (arg === '-v') flags.version = true;
    else if (arg.startsWith('--no-')) flags[arg.slice(5)] = false;
    else if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=', 2) as [string, string | undefined];
      if (inline !== undefined) flags[key] = inline;
      else if (key === 'port' && argv[i + 1]) flags[key] = argv[++i]!;
      else flags[key] = true;
    } else positionals.push(arg);
  }
  return { command: positionals.shift(), positionals, flags };
}

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
}

/** How agent harnesses should launch `openpaper mcp` (absolute paths, no shell needed). */
function mcpLaunch() {
  return { command: process.execPath, args: [...process.execArgv, process.argv[1]!, 'mcp'] };
}

async function main() {
  const argv = process.argv.slice(2);
  const { command, positionals, flags } = parseArgs(argv);
  const paths = resolvePaths();
  const port = flags.port ? Number(flags.port) : undefined;

  if (flags.version) return console.log(VERSION);
  if (!command || (command === 'help' && !positionals.length)) return console.log(HELP);

  // Design tools: `openpaper tools`, `openpaper help <tool>` and `openpaper <tool> …`.
  if (command === 'tools' || command === 'help' || !CLI_COMMANDS.has(command)) {
    const tools = await import('./tools/command-line.ts');
    const rest = argv.filter((_, i) => i !== argv.indexOf(command));
    const options = { paths, ...tools.environmentOptions() };
    if (command === 'tools') process.exitCode = tools.toolsCommand(rest);
    else if (command !== 'help') process.exitCode = await tools.runToolCommand(command, rest, options);
    else if (CLI_COMMANDS.has(positionals[0]!)) console.log(HELP);
    else process.exitCode = await tools.runToolCommand(positionals[0]!, ['--help'], options);
    return;
  }
  // An agent working through the CLI (the built-in agent sets this) gets the design tools and nothing else.
  if (process.env.OPENPAPER_CLI_SANDBOX) {
    console.error('Only the design tools run here: `openpaper tools` lists them.');
    process.exitCode = 1;
    return;
  }
  if (flags.help) return console.log(HELP);

  switch (command) {
    case 'serve': {
      const { startServer } = await import('./server.ts');
      const server = await startServer({ paths, port: port ?? DEFAULT_PORT, dev: flags.dev === true });
      console.log(`OpenPaper ${VERSION} running at ${server.url}`);
      console.log(`MCP endpoint: ${server.url}${MCP_PATH}`);
      if (flags.open !== false && !process.env.OPENPAPER_BACKGROUND) openBrowser(server.editorUrl);
      return;
    }
    case 'start': {
      const p = await ensureServer(paths, { port });
      const url = `http://127.0.0.1:${p}`;
      console.log(`OpenPaper is running at ${url}`);
      if (flags.open !== false) openBrowser(url);
      return;
    }
    case 'mcp': {
      const { runStdioRelay } = await import('./mcp/stdio-relay.ts');
      await runStdioRelay({ ensureServer: () => ensureServer(paths, { port }) });
      return;
    }
    case 'install':
    case 'disconnect': {
      const adding = command === 'install';
      const targets = flags.all ? Object.keys(HARNESSES) : positionals;
      if (!targets.length) {
        console.error(`Name at least one agent: ${Object.keys(HARNESSES).join(', ')} (or --all)`);
        process.exitCode = 1;
        return;
      }
      const launch = mcpLaunch();
      for (const target of targets) {
        if (!isHarnessId(target)) {
          console.error(`✗ ${target}: unknown agent`);
          process.exitCode = 1;
          continue;
        }
        const result = await (adding ? installHarness : uninstallHarness)(target, launch);
        if (result.ok) {
          const done = adding ? (result.changed ? 'added to' : 'already in') : result.changed ? 'removed from' : 'not in';
          console.log(`✓ ${result.label}: ${done} ${result.path}`);
        }
        else {
          console.error(`✗ ${target}: ${result.reason}${result.path ? ` (${result.path})` : ''}`);
          process.exitCode = 1;
        }
      }
      console.log(adding ? '\nRestart your agent so it picks up the new MCP server.' : '\nRestart your agent so it stops loading OpenPaper.');
      return;
    }
    case 'status': {
      const running = await findRunningServer(paths, port);
      if (!running) {
        console.log('OpenPaper is not running. Start it with `openpaper start`.');
        process.exitCode = 1;
        return;
      }
      const info = await readServerInfo(paths);
      console.log(`OpenPaper ${running.health.version} is running (pid ${running.health.pid})`);
      console.log(`Editor: http://127.0.0.1:${running.port}`);
      console.log(`MCP:    http://127.0.0.1:${running.port}${MCP_PATH}`);
      if (info) console.log(`Since:  ${info.startedAt}`);
      console.log(`Data:   ${paths.home}`);
      return;
    }
    case 'stop': {
      const running = await findRunningServer(paths, port);
      if (!running) return console.log('OpenPaper is not running.');
      await fetch(`http://127.0.0.1:${running.port}${SHUTDOWN_PATH}`, { method: 'POST' }).catch(() => {});
      console.log('OpenPaper stopped.');
      return;
    }
    case 'doctor': {
      const browser = findBrowserExecutable();
      const running = await findRunningServer(paths, port);
      console.log(`OpenPaper ${VERSION}`);
      console.log(`Node:     ${process.version}`);
      console.log(`Data dir: ${paths.home}`);
      console.log(`Exports:  ${paths.exports}`);
      console.log(`Browser:  ${browser ?? 'not found — screenshots/exports need Chrome, Edge, Brave or Chromium (set OPENPAPER_BROWSER)'}`);
      console.log(`Server:   ${running ? `running on port ${running.port}` : 'not running'}`);
      console.log(`MCP:      ${JSON.stringify(mcpLaunch())}`);
      return;
    }
    default:
      console.error(`Unknown command "${command}".\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
