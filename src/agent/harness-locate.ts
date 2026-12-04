import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let cached: {exe:string; expires:number} | undefined;

export function harnessBinary(): string {
  if (process.env.DSH_BIN) return process.env.DSH_BIN;
  if (process.platform !== 'win32') return 'dsh';
  if (cached && cached.expires > Date.now() && existsSync(cached.exe)) return cached.exe;

  // Desktop bundles a CLI shim even when the user has never added it to PATH.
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
  const result = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {encoding:'utf8',windowsHide:true,timeout:6000});
  for (const dir of (result.stdout || '').split(/\r?\n/).filter(Boolean)) {
    const exe = join(dir,'resources','runtime','cli','bin','dsh.cmd');
    if (existsSync(exe)) {
      cached = {exe,expires:Date.now()+60000};
      return exe;
    }
  }
  return 'dsh';
}
