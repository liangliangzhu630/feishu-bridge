import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { codexVersion, codexVersionAsync, resolveCodexBin } from '../src/agent/codex-appserver/locate';
import { paths } from '../src/config/paths';
import { writeNodeExecutable } from './helpers/node-executable';

// locate 模块级缓存（QW-9）：bin/版本只在成功时缓存、force 强制重探、同步与
// 异步版本探测共享一份缓存。版本 fixture 在各平台运行真实子进程。

const dir = mkdtempSync(join(tmpdir(), 'locate-'));

/** 每次执行都追加计数，验证缓存命中时没有启动另一个进程。 */
function fakeBin(name: string, body: string): { bin: string; runs: () => number } {
  const { bin, script } = writeNodeExecutable(dir, name,
    `require('node:fs').appendFileSync(__filename + '.count', 'run\\n');\n${body}\n`);
  return {
    bin,
    runs: () => {
      try {
        return readFileSync(`${script}.count`, 'utf8').trim().split('\n').length;
      } catch {
        return 0;
      }
    },
  };
}

/** 跑一段代码时临时替换 CODEX_BIN（resolveCodexBin 的最高优先级探测分支）。 */
function withCodexBinEnv<T>(value: string, fn: () => T): T {
  const prev = process.env.CODEX_BIN;
  process.env.CODEX_BIN = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = prev;
  }
}

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllEnvs());

describe('resolveCodexBin 缓存', () => {
  it('命中后不重探；force 重探；缓存路径消失则自动失效', () => {
    const { bin: a } = writeNodeExecutable(dir, 'codex-a', '');
    const { bin: b } = writeNodeExecutable(dir, 'codex-b', '');

    expect(withCodexBinEnv(a, () => resolveCodexBin({ force: true }))).toBe(a);
    // 环境换了但缓存仍有效（路径还存在）→ 不重探
    expect(withCodexBinEnv(b, () => resolveCodexBin())).toBe(a);
    // force 绕过缓存 → 看到新 CODEX_BIN
    expect(withCodexBinEnv(b, () => resolveCodexBin({ force: true }))).toBe(b);
    // 缓存的 bin 被删 → existsSync 复验失败，自动重探
    rmSync(b);
    expect(withCodexBinEnv(a, () => resolveCodexBin())).toBe(a);
  });

  it.skipIf(process.platform !== 'win32')('finds the Windows desktop cache without PATH and prefers an active CLI', () => {
    const cache = join(dir, 'OpenAI', 'Codex', 'bin', 'desktop-release');
    mkdirSync(cache, { recursive: true });
    const desktopExe = join(cache, 'codex.exe');
    writeFileSync(desktopExe, '');
    vi.stubEnv('LOCALAPPDATA', dir);
    vi.stubEnv('APPDATA', dir);
    vi.stubEnv('ProgramFiles', dir);
    vi.stubEnv('USERPROFILE', dir);
    vi.stubEnv('PATH', '');
    vi.stubEnv('Path', '');
    for (const key of [
      'CODEX_BIN', 'CODEX_CLI_PATH', 'CODEX_INSTALL_DIR', 'CODEX_HOME', 'PNPM_HOME',
      'NPM_CONFIG_PREFIX', 'npm_config_prefix', 'NPM_CONFIG_GLOBAL_BIN_DIR', 'npm_config_global_bin_dir',
      'NVM_BIN', 'NVM_SYMLINK', 'VOLTA_HOME', 'BUN_INSTALL', 'XDG_DATA_HOME',
    ]) {
      vi.stubEnv(key, undefined);
    }
    const privateBinDir = paths.codexCliBinDir;
    paths.codexCliBinDir = join(dir, 'private');
    try {
      expect(resolveCodexBin({ force: true })).toBe(desktopExe);

      const npmGlobal = join(dir, 'npm');
      mkdirSync(npmGlobal);
      const { bin } = writeNodeExecutable(npmGlobal, 'codex', 'console.log("codex-cli 1.2.3");');
      expect(resolveCodexBin({ force: true })).toBe(bin);
    } finally {
      paths.codexCliBinDir = privateBinDir;
    }
  });
});

describe('codexVersion / codexVersionAsync 缓存', () => {
  it('成功结果缓存且同步/异步共享；force 重新 spawn', async () => {
    const { bin, runs } = fakeBin('codex with spaces 中文', 'console.log("fake-codex 9.9.9");');

    expect(codexVersion(bin)).toBe('fake-codex 9.9.9');
    expect(runs()).toBe(1);
    // 第二次同步：缓存命中，零 spawn
    expect(codexVersion(bin)).toBe('fake-codex 9.9.9');
    expect(runs()).toBe(1);
    // 异步路径共享同一缓存
    expect(await codexVersionAsync(bin)).toBe('fake-codex 9.9.9');
    expect(runs()).toBe(1);
    // force（DM 体检）重新 spawn
    expect(await codexVersionAsync(bin, { force: true })).toBe('fake-codex 9.9.9');
    expect(runs()).toBe(2);
  });

  it('失败（非零退出）返回 null 且不缓存，下次仍重探', async () => {
    const { bin, runs } = fakeBin('codex-bad', 'process.exit(3);');

    expect(codexVersion(bin)).toBeNull();
    expect(runs()).toBe(1);
    expect(await codexVersionAsync(bin)).toBeNull();
    expect(runs()).toBe(2);
    expect(codexVersion(bin)).toBeNull();
    expect(runs()).toBe(3);
  });

  it('bin 不存在时异步返回 null 而不抛', async () => {
    expect(await codexVersionAsync(join(dir, 'no-such-codex'))).toBeNull();
  });
});

describe('codexVersionAsync 真实子进程', () => {
  it('对 node 自身返回 --version 输出（跨平台冒烟）', async () => {
    expect(await codexVersionAsync(process.execPath, { force: true })).toBe(process.version);
  });
});
