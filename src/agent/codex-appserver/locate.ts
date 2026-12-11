import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../../config/paths';
import { cliPath, cliSearchDirectories, findCli, isCliExecutable, resolveCliOverride } from '../../platform/cli-locate';
import { readCliOutput, spawnProcessSync } from '../../platform/spawn';

// 只缓存成功结果。体检可用 force 刷新，卸载后路径失效也会重新探测。
let binCache: string | null = null;
const versionCache = new Map<string, string>();

export function resolveCodexBin(opts?: { force?: boolean }): string | null {
  if (!opts?.force && binCache && isCliExecutable(binCache)) return binCache;
  binCache = locateBin() ?? null;
  return binCache;
}

function locateBin(): string | undefined {
  const env = process.env;
  const directories = cliSearchDirectories();
  const current = cliPath(env.CODEX_HOME || join(homedir(), '.codex'), 'packages', 'standalone', 'current');
  const command = resolveCliOverride(env.CODEX_BIN, directories)
    ?? findCli('codex', directories)
    ?? findCli('codex', [
      cliPath(env.CODEX_INSTALL_DIR),
      paths.codexCliBinDir,
      cliPath(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'),
      cliPath(current, 'bin'), current,
    ])
    ?? resolveCliOverride(env.CODEX_CLI_PATH, directories);
  if (command) return command;

  if (process.platform === 'win32') return windowsDesktopBin();
  if (process.platform === 'darwin') {
    const app = 'Codex.app/Contents/Resources';
    return findCli('codex', [
      join('/Applications', app), join('/Applications', app, 'bin'),
      join(homedir(), 'Applications', app), join(homedir(), 'Applications', app, 'bin'),
    ]);
  }
  return undefined;
}

/** Windows Codex desktop exports its CLI to a per-user cache. Upgrades can leave older copies. */
function windowsDesktopBin(): string | undefined {
  const root = cliPath(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  if (!root) return undefined;
  const flat = findCli('codex.exe', [root]);
  if (flat) return flat;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const candidates = entries.filter(entry => entry.isDirectory()).flatMap(entry => {
    const path = join(root, entry.name, 'codex.exe');
    try {
      const file = statSync(path, { throwIfNoEntry: false });
      return file?.isFile() ? [{ path, created: file.birthtimeMs }] : [];
    } catch {
      return [];
    }
  });
  return candidates.sort((a, b) => b.created - a.created || a.path.localeCompare(b.path))[0]?.path;
}

/** Synchronous version lookup for service and command-line tooling. */
export function codexVersion(bin: string, opts?: { force?: boolean }): string | null {
  if (!opts?.force) {
    const hit = versionCache.get(bin);
    if (hit !== undefined) return hit;
  }
  let out: string | null;
  try {
    const res = spawnProcessSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000 });
    out = res.status === 0 && typeof res.stdout === 'string' ? res.stdout.trim() || null : null;
  } catch {
    out = null;
  }
  if (out !== null) versionCache.set(bin, out);
  return out;
}

export async function codexVersionAsync(bin: string, opts?: { force?: boolean }): Promise<string | null> {
  if (!opts?.force) {
    const hit = versionCache.get(bin);
    if (hit !== undefined) return hit;
  }
  const out = await readCliOutput(bin, ['--version'], 5000);
  if (out !== null) versionCache.set(bin, out);
  return out;
}
