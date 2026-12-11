import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { cliPath, cliSearchDirectories, findCli, resolveCliOverride } from '../../platform/cli-locate';

export interface CursorLauncher {
  command: string;
  args: readonly string[];
  name: 'Cursor CLI' | 'Grok Build';
  login: 'cursor-agent login' | 'grok login';
}

function launcher(command: string): CursorLauncher {
  const grok = /^grok(?:\.(?:exe|com|cmd|bat|ps1))?$/i.test(basename(command));
  return grok ? { command, args: ['agent', 'stdio'], name: 'Grok Build', login: 'grok login' }
    : { command, args: ['acp'], name: 'Cursor CLI', login: 'cursor-agent login' };
}

export function locateCursorCli(): CursorLauncher | undefined {
  const directories = cliSearchDirectories();
  const legacy = cliPath(process.env.LOCALAPPDATA, 'cursor-agent');
  const legacyDirs = [legacy, cliPath(legacy, 'dist-package')];
  const grokBin = cliPath(process.env.GROK_HOME || join(homedir(), '.grok'), 'bin');
  const configured = process.env.CURSOR_AGENT_BIN?.trim();
  if (configured) {
    const command = resolveCliOverride(configured, [...directories, ...legacyDirs, grokBin].filter(dir => dir !== undefined));
    return command ? launcher(command) : undefined;
  }

  // The generic agent command is safe to select from Cursor's own install directory.
  const command = findCli('cursor-agent', [...directories, ...legacyDirs])
    ?? findCli('agent', legacyDirs)
    ?? findCli('grok', [...directories, grokBin]);
  return command ? launcher(command) : undefined;
}
