import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBackend } from '../src/agent';
import { ClaudeAgentBackend, type ClaudeSdkFacade } from '../src/agent/claude-agent/backend';

/**
 * claude-agent 的 /resume 历史发现：listThreads/readHistory 走 SDK 的本地会话存储
 * 读取（~/.claude/projects，纯文件系统、无 API 成本，与 `claude -r` 同源）。
 * 这里只做「不抛错 + 形状正确」的容错冒烟（真实数据随机器而变，故不断言条数）。
 */
describe('claude-agent /resume 历史发现（文件系统读，无网络）', () => {
  const be = createBackend('claude-agent');

  it('capabilities.resume=true（历史卡开启）', () => {
    expect(be.capabilities?.resume).toBe(true);
  });

  it('listThreads 永远返回数组、不抛错；条目形状正确（若有）', async () => {
    const list = await be.listThreads(process.cwd(), 5);
    expect(Array.isArray(list)).toBe(true);
    for (const t of list) {
      expect(typeof t.sessionId).toBe('string');
      expect(typeof t.preview).toBe('string');
      expect(typeof t.updatedAt).toBe('number');
    }
    // 按 updatedAt 倒序
    for (let i = 1; i < list.length; i++) expect(list[i - 1]!.updatedAt).toBeGreaterThanOrEqual(list[i]!.updatedAt);
  });

  it('rejects a missing session before starting a Claude query', async () => {
    await expect(be.resumeThread({
      cwd: process.cwd(), sessionId: '00000000-0000-0000-0000-000000000000', mode: 'full',
    })).rejects.toThrow('Claude session not found');
  });

  it('readHistory 对不存在的会话返回空、不抛错', async () => {
    const h = await be.readHistory(process.cwd(), '00000000-0000-0000-0000-000000000000');
    expect(h).toEqual({ turns: [], totalTurns: 0 });
  });

  it('reads the latest actual Claude model without starting a query', async () => {
    const assistant = (model: string, parent: string | null = null) => ({
      type: 'assistant' as const, uuid: model, session_id: 'session-id',
      parent_tool_use_id: parent, parent_agent_id: null, message: { model },
    });
    const sdk: ClaudeSdkFacade = {
      query: vi.fn(), listSessions: vi.fn(), getSessionInfo: vi.fn(), renameSession: vi.fn(),
      getSessionMessages: vi.fn(async () => [
        assistant('old-model'), assistant('current-model'), assistant('subagent-model', 'tool-id'), assistant('<synthetic>'),
      ]),
    };
    const backend = new ClaudeAgentBackend(async () => sdk);
    await expect(backend.readModelName({ cwd: process.cwd(), sessionId: 'session-id', model: 'default' }))
      .resolves.toBe('current-model');
    expect(sdk.query).not.toHaveBeenCalled();
  });

  it('reads the configured model for a new bot before its first assistant response', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'bridge-claude-model-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('ANTHROPIC_MODEL', undefined);
    const sdk: ClaudeSdkFacade = {
      query: vi.fn(), listSessions: vi.fn(), getSessionInfo: vi.fn(), renameSession: vi.fn(),
      getSessionMessages: vi.fn(async () => []),
    };
    const loadSdk = vi.fn(async () => sdk);
    const backend = new ClaudeAgentBackend(loadSdk);
    const projectSettingsDir = join(configDir, 'project', '.claude');
    const session = { cwd: join(configDir, 'project'), sessionId: 'session-id', model: 'default' };
    try {
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify({
        model: 'ignored-by-env', env: { ANTHROPIC_MODEL: 'local-default-model' },
      }));
      await expect(backend.readModelName()).resolves.toBe('local-default-model');
      expect(loadSdk).not.toHaveBeenCalled();
      await expect(backend.readModelName(session)).resolves.toBe('local-default-model');

      mkdirSync(projectSettingsDir, { recursive: true });
      writeFileSync(join(projectSettingsDir, 'settings.json'), JSON.stringify({
        env: { ANTHROPIC_MODEL: 'sonnet', ANTHROPIC_DEFAULT_SONNET_MODEL: 'project-model' },
      }));
      await expect(backend.readModelName(session)).resolves.toBe('project-model');
      await expect(backend.readModelName({ ...session, model: 'saved-model' })).resolves.toBe('saved-model');
      expect(sdk.query).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
