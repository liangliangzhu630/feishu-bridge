import { homedir } from 'node:os';
import { join } from 'node:path';
import { cliPath, cliSearchDirectories, findCli, isCliExecutable, resolveCliOverride } from '../platform/cli-locate';
import { spawnProcessSync, windowsPowerShell } from '../platform/spawn';

let cachedDesktop: { executable?: string; expires: number } | undefined;

export function harnessBinary(): string | undefined {
  const directories = cliSearchDirectories();
  const configured = process.env.DSH_BIN?.trim();
  if (configured) return resolveCliOverride(configured, directories);
  const command = findCli('dsh', directories);
  if (command) return command;

  if (process.platform === 'darwin') {
    const app = 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin';
    return findCli('dsh', [join('/Applications', app), join(homedir(), 'Applications', app)]);
  }
  if (process.platform !== 'win32') return undefined;

  const env = process.env;
  return bundledWindowsCli([
    cliPath(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness'),
    cliPath(env.ProgramFiles, 'DeepSeek Harness'),
    cliPath(env['ProgramFiles(x86)'], 'DeepSeek Harness'),
  ]) ?? registeredWindowsCli();
}

function bundledWindowsCli(installDirs: readonly (string | undefined)[]): string | undefined {
  return findCli('dsh', installDirs.map(dir => cliPath(dir, 'resources', 'runtime', 'cli', 'bin')));
}

function registeredWindowsCli(): string | undefined {
  if (cachedDesktop && cachedDesktop.expires > Date.now()) {
    const { executable } = cachedDesktop;
    if (!executable || isCliExecutable(executable)) return executable;
  }
  // Custom-directory installers publish InstallLocation even when PATH integration is off.
  const script = String.raw`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue |
      Where-Object Path | ForEach-Object { Split-Path $_.Path }
    foreach ($root in 'HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node') {
      Get-ItemProperty "$root\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue |
        Where-Object DisplayName -eq 'DeepSeek Harness' |
        ForEach-Object { $_.InstallLocation }
    }
  `;
  const result = spawnProcessSync(windowsPowerShell(), [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  const executable = bundledWindowsCli(String(result.stdout ?? '').split(/\r?\n/));
  cachedDesktop = { executable, expires: Date.now() + 30_000 };
  return executable;
}
