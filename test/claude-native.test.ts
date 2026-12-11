import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendNotInstalledError, isBackendDepInstalled, loadBackendDep } from '../src/agent/backend-loader';
import { ClaudeAgentBackend, type ClaudeSdkFacade } from '../src/agent/claude-agent/backend';
import { locateClaudeCode } from '../src/agent/claude-agent/locate';
import * as cliLocate from '../src/platform/cli-locate';
import { writeNodeExecutable } from './helpers/node-executable';

vi.mock('../src/agent/backend-loader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent/backend-loader')>()),
  isBackendDepInstalled: vi.fn(() => false),
  loadBackendDep: vi.fn(),
}));

const isWin = process.platform === 'win32';
const exeName = isWin ? 'claude.exe' : 'claude';
let profile: string;

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'bridge-claude-native-'));
  vi.stubEnv('PATH', '');
  if (isWin) vi.stubEnv('Path', '');
  vi.stubEnv('CLAUDE_BIN', undefined);
  vi.stubEnv(isWin ? 'USERPROFILE' : 'HOME', profile);
  vi.stubEnv('APPDATA', profile);
  vi.stubEnv('LOCALAPPDATA', profile);
  for (const key of ['NPM_CONFIG_PREFIX', 'npm_config_prefix', 'PNPM_HOME', 'NPM_CONFIG_GLOBAL_BIN_DIR', 'npm_config_global_bin_dir']) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(profile, { recursive: true, force: true });
});

function createExecutable(directory: string): string {
  mkdirSync(directory, { recursive: true });
  const executable = join(directory, exeName);
  writeFileSync(executable, '', { mode: 0o755 });
  return executable;
}

const sessionId = '00000000-0000-4000-8000-000000000000';

function mockSdk() {
  const query = vi.fn<ClaudeSdkFacade['query']>(() => Object.assign((async function* () {
    yield { type: 'result', subtype: 'success', structured_output: { title: '测试标题' } } as SDKMessage;
  })(), {
    close: () => {},
    supportedModels: async () => [{ value: 'local-model', displayName: 'Local Model' }],
  }) as unknown as Query);
  return {
    query,
    getSessionInfo: vi.fn(async () => ({ sessionId, summary: 'test session', lastModified: 1 })),
    listSessions: vi.fn(),
    getSessionMessages: vi.fn(),
    renameSession: vi.fn(),
  } satisfies ClaudeSdkFacade;
}

describe('Claude Code discovery and SDK use', () => {
  it.skipIf(!isWin)('finds the npm native executable even when the user npm bin is absent from PATH', () => {
    const npm = join(profile, 'npm');
    const native = createExecutable(join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin'));
    writeFileSync(join(npm, 'claude.cmd'), '');
    expect(locateClaudeCode().executable).toBe(native);

    const nativeDirectory = join(profile, '本机程序 with spaces');
    const executable = createExecutable(nativeDirectory);
    vi.stubEnv('PATH', ['relative-entry', `"${nativeDirectory}"`].join(delimiter));
    expect(locateClaudeCode().executable).toBe(executable);

    const overrideExecutable = createExecutable(join(profile, 'other'));
    vi.stubEnv('CLAUDE_BIN', `"${overrideExecutable}"`);
    expect(locateClaudeCode().executable).toBe(overrideExecutable);

    vi.stubEnv('CLAUDE_BIN', join(profile, 'missing', 'claude.cmd'));
    expect(locateClaudeCode()).toEqual({ executable, invalidOverride: true });
  });

  it.skipIf(!isWin)('uses the SDK process hook for a pnpm-style shim found outside PATH', async () => {
    const pnpm = join(profile, 'pnpm');
    const bin = join(pnpm, 'bin');
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, 'claude.cmd');
    writeFileSync(shim, '');
    vi.stubEnv('PNPM_HOME', pnpm);
    const sdk = mockSdk();
    const backend = new ClaudeAgentBackend(async () => sdk);

    await (await backend.startThread({ cwd: profile, mode: 'full' })).close();
    expect(sdk.query.mock.calls[0]?.[0].options).toMatchObject({
      pathToClaudeCodeExecutable: shim,
      spawnClaudeCodeProcess: expect.any(Function),
    });
  });

  it('uses the same CLI for new and resumed sessions, model discovery and generated titles', async () => {
    const executable = createExecutable(join(profile, '本机程序 with spaces'));
    vi.stubEnv('CLAUDE_BIN', executable);
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9999');
    vi.stubEnv('ANTHROPIC_MODEL', 'local-model');
    const sdk = mockSdk();
    const backend = new ClaudeAgentBackend(async () => sdk);

    await (await backend.startThread({ cwd: profile, mode: 'full' })).close();
    await (await backend.resumeThread({ cwd: profile, mode: 'full', sessionId })).close();
    await expect(backend.listModels()).resolves.toEqual([expect.objectContaining({ id: 'local-model' })]);
    await expect(backend.generateSessionTitle({ cwd: profile, prompt: 'title', model: 'local-model', effort: 'low' }))
      .resolves.toBe('测试标题');

    expect(sdk.query).toHaveBeenCalledTimes(4);
    for (const [input] of sdk.query.mock.calls) expect(input.options?.pathToClaudeCodeExecutable).toBe(executable);
    expect(sdk.query.mock.calls[1]?.[0].options).toMatchObject({ resume: sessionId });
    expect(sdk.query.mock.calls[0]?.[0].options?.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999', ANTHROPIC_MODEL: 'local-model',
    });
  });

  it('distinguishes the native CLI from the SDK and retries after the SDK is installed', async () => {
    const { bin: executable } = writeNodeExecutable(profile, 'claude', 'console.log("2.1.334 (Claude Code)");');
    vi.stubEnv('CLAUDE_BIN', executable);
    const sdk = mockSdk();
    vi.mocked(loadBackendDep)
      .mockRejectedValueOnce(new BackendNotInstalledError('@anthropic-ai/claude-agent-sdk'))
      .mockResolvedValueOnce(sdk);
    vi.mocked(isBackendDepInstalled).mockReturnValueOnce(false).mockReturnValueOnce(true);
    const backend = new ClaudeAgentBackend();

    expect(await backend.doctor()).toMatchObject({ ok: false, installable: true, location: executable });
    const options = { cwd: profile, mode: 'full' as const };
    await expect(backend.startThread(options)).rejects.toBeInstanceOf(BackendNotInstalledError);
    expect(await backend.doctor()).toMatchObject({ ok: true, location: executable });
    await (await backend.startThread(options)).close();
    expect(sdk.query).toHaveBeenCalledOnce();
  });

  it('reports an installed SDK and an unlaunchable external CLI separately', async () => {
    const { bin } = writeNodeExecutable(profile, 'claude', 'process.exit(3);');
    vi.stubEnv('CLAUDE_BIN', bin);
    vi.mocked(isBackendDepInstalled).mockReturnValueOnce(true);
    await expect(new ClaudeAgentBackend().doctor()).resolves.toMatchObject({
      ok: false, location: bin, depState: 'installed', installable: false,
    });
  });

  it('leaves CLI selection to the SDK when no native executable is found', async () => {
    const findCli = vi.spyOn(cliLocate, 'findCli').mockReturnValue(undefined);
    const sdk = mockSdk();
    const backend = new ClaudeAgentBackend(async () => sdk);
    try {
      await (await backend.startThread({ cwd: profile, mode: 'full' })).close();
      expect(sdk.query.mock.calls[0]?.[0].options?.pathToClaudeCodeExecutable).toBeUndefined();
    } finally {
      findCli.mockRestore();
    }
  });
});
