import { dirname, join } from 'node:path';
import { cliSearchDirectories, findCli, isCliExecutable, resolveCliOverride } from '../../platform/cli-locate';
import { isWindowsShellShim } from '../../platform/spawn';

export function locateClaudeCode(): { executable?: string; invalidOverride?: boolean } {
  const directories = cliSearchDirectories();
  const configured = process.env.CLAUDE_BIN?.trim();
  const explicit = resolveCliOverride(configured, directories);
  if (explicit) return { executable: explicit };

  const command = findCli('claude', directories);
  // Recent global npm releases put the native CLI next to the package. Older
  // releases and pnpm shims are launched through the SDK's process hook.
  const native = command && isWindowsShellShim(command)
    ? join(dirname(command), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    : undefined;
  const executable = native && isCliExecutable(native) ? native : command;
  return { executable, invalidOverride: Boolean(configured) };
}
