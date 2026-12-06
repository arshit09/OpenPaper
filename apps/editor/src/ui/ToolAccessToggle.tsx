import { CLI_RUNNERS, type AgentToolAccess } from '@openpaper/core';
import { useEditor } from '../state/store.ts';
import { setAgentConfig } from '../sync/session.ts';
import { RUNNER_NAMES } from './RunnerPicker.tsx';

const OPTIONS: Array<{ via: AgentToolAccess; label: string; title: string }> = [
  { via: 'mcp', label: 'MCP', title: 'MCP: the agent calls the design tools directly' },
  {
    via: 'cli',
    label: 'CLI',
    title: 'CLI: the agent runs the design tools as openpaper commands, in a shell that runs nothing else',
  },
];

/**
 * MCP or CLI: whether the agent uses the design tools as MCP tools or as `openpaper` commands. One setting,
 * shared by the dock and the prompt beside a selection. Codex and Antigravity work through MCP only.
 */
export function ToolAccessToggle({ className }: { className?: string }) {
  const config = useEditor((s) => s.agentConfig);
  if (!config) return null;
  const cliOk = CLI_RUNNERS.includes(config.runner);
  // Anything but 'cli' counts as MCP, the server's default, so one option always shows as chosen: a server older
  // than this toggle sends no `via` at all.
  const via: AgentToolAccess = cliOk && config.via === 'cli' ? 'cli' : 'mcp';
  return (
    <div role="radiogroup" aria-label="How the agent uses the design tools" className={`op-via-toggle${className ? ` ${className}` : ''}`}>
      {OPTIONS.map((o) => {
        // aria-disabled rather than disabled, so the reason still shows on hover.
        const unavailable = o.via === 'cli' && !cliOk;
        return (
          <button
            key={o.via}
            type="button"
            role="radio"
            aria-checked={via === o.via}
            aria-disabled={unavailable || undefined}
            className={via === o.via ? 'on' : undefined}
            title={
              unavailable
                ? `${RUNNER_NAMES[config.runner].name} works through MCP only: OpenPaper can't hold its shell to openpaper commands.`
                : o.title
            }
            onClick={() => {
              if (!unavailable && o.via !== (config.via ?? 'mcp')) void setAgentConfig({ via: o.via }).catch(() => {});
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
