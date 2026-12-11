import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, isAbsolute, join, resolve } from 'node:path';

const IS_WIN = process.platform === 'win32';
const WINDOWS_EXTENSIONS = ['.exe', '.com', '.cmd', '.bat', '.ps1'];

function unquote(value: string): string {
  return value.trim().replace(/^"(.*)"$/, '$1');
}

/** Under a configured absolute directory, without an implicit cwd fallback. */
export function cliPath(root: string | undefined, ...parts: string[]): string | undefined {
  const dir = unquote(root ?? '').replace(/^~[/\\]/, homedir() + '/');
  return isAbsolute(dir) ? join(dir, ...parts) : undefined;
}

export function isCliExecutable(file: string): boolean {
  if (!isAbsolute(file) || (IS_WIN && !WINDOWS_EXTENSIONS.includes(extname(file).toLowerCase()))) return false;
  try {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    if (!IS_WIN) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** PATH and conventional global bins used by native and package-manager installs. */
export function cliSearchDirectories(): string[] {
  const home = homedir();
  const env = process.env;
  const path = env.PATH ?? (IS_WIN ? env.Path : undefined) ?? '';
  const pnpmHome = cliPath(env.PNPM_HOME);
  const defaultPnpmHome = cliPath(env.XDG_DATA_HOME, 'pnpm') ?? (IS_WIN
    ? cliPath(env.LOCALAPPDATA, 'pnpm')
    : process.platform === 'darwin' ? join(home, 'Library', 'pnpm') : join(home, '.local', 'share', 'pnpm'));
  const dirs = [
    ...path.split(delimiter).map(dir => cliPath(dir)),
    join(home, '.local', 'bin'),
    cliPath(env.NPM_CONFIG_PREFIX ?? env.npm_config_prefix, ...(IS_WIN ? [] : ['bin'])),
    cliPath(env.NPM_CONFIG_GLOBAL_BIN_DIR ?? env.npm_config_global_bin_dir),
    cliPath(pnpmHome, 'bin'), pnpmHome,
    cliPath(defaultPnpmHome, 'bin'), defaultPnpmHome,
    cliPath(env.VOLTA_HOME || join(home, '.volta'), 'bin'),
    cliPath(env.NVM_BIN),
    cliPath(env.BUN_INSTALL || join(home, '.bun'), 'bin'),
    ...(IS_WIN ? [
      cliPath(env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
      cliPath(env.LOCALAPPDATA, 'Yarn', 'bin'),
      cliPath(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
      cliPath(env.ProgramFiles, 'WinGet', 'Links'),
      cliPath(env.NVM_SYMLINK),
    ] : [
      join(home, '.npm-global', 'bin'),
      cliPath(env.YARN_GLOBAL_FOLDER, 'node_modules', '.bin'),
      join(home, '.yarn', 'bin'),
      '/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin',
    ]),
  ];
  const seen = new Set<string>();
  return dirs.filter((dir): dir is string => {
    if (!dir) return false;
    const key = IS_WIN ? dir.toLowerCase() : dir;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findCli(name: string, directories: readonly (string | undefined)[]): string | undefined {
  const names = IS_WIN && !extname(name) ? WINDOWS_EXTENSIONS.map(ext => name + ext) : [name];
  for (const dir of directories) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const filename of names) {
      const file = join(dir, filename);
      if (isCliExecutable(file)) return file;
    }
  }
  return undefined;
}

/** The override can name a command or an explicitly chosen file path. */
export function resolveCliOverride(value: string | undefined, directories: readonly string[]): string | undefined {
  const configured = unquote(value ?? '');
  if (!configured) return undefined;
  if (!isAbsolute(configured) && !/[\\/]/.test(configured)) return findCli(configured, directories);
  // Preserve percent signs in literal paths. Windows shell-variable expansion
  // has already happened if the administrator used it when setting the value.
  const file = cliPath(configured) ?? resolve(configured);
  return isCliExecutable(file) ? file : undefined;
}
