import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const available = new Set<string>();
vi.mock('../src/agent/backend-registry', async (original) => ({
  ...await original<typeof import('../src/agent/backend-registry')>(),
  createBackend: (id: string) => ({
    doctor: async () => ({ ok: available.has(id), version: available.has(id) ? '1.2.3' : null }),
  }),
}));

import { detectAgents, effectiveDefaultBackend, backendForProject } from '../src/agent/detect';

beforeEach(() => available.clear());
afterEach(() => vi.restoreAllMocks());

describe('智能默认 effectiveDefaultBackend（detect 推导）', () => {
  it('有 codex → codex-appserver', async () => {
    for (const id of ['codex-appserver', 'claude-agent', 'dsh-acp']) available.add(id);
    expect(await effectiveDefaultBackend({ force: true })).toBe('codex-appserver');
  });

  it.each(['claude-agent', 'dsh-acp'])('可找到 %s 时使用该后端作为默认', async (id) => {
    available.add(id);
    expect(await effectiveDefaultBackend({ force: true })).toBe(id);
  });

  it('都无 → 回退 codex-appserver 占位（doctor 会报需安装）', async () => {
    expect(await effectiveDefaultBackend({ force: true })).toBe('codex-appserver');
  });

  it('Cursor 由机器人或项目显式选择', async () => {
    available.add('cursor-acp');
    expect(await backendForProject({ backend: 'cursor-acp' })).toBe('cursor-acp');
    expect(await effectiveDefaultBackend({ force: true })).toBe('codex-appserver');
  });
});

describe('backendForProject：显式优先（须为已注册后端），否则有效默认', () => {
  it('项目显式选了已注册后端 codex-appserver → 用它（不探测）', async () => {
    available.add('claude-agent'); // 即便探不到 codex，显式值也优先
    expect(await backendForProject({ backend: 'codex-appserver' })).toBe('codex-appserver');
  });

  it('项目指向已移除后端（旧 claude-sdk 配置）→ 回退有效默认 codex-appserver（避免 createBackend 抛未知后端）', async () => {
    available.add('codex-appserver');
    expect(await backendForProject({ backend: 'claude-sdk' }, { force: true })).toBe('codex-appserver');
  });

  it('项目没选 → 落有效默认', async () => {
    available.add('dsh-acp');
    expect(await backendForProject({}, { force: true })).toBe('dsh-acp');
  });
});

describe('detectAgents：按 agent 维度分组', () => {
  it('分别报告各 Agent 的可用状态', async () => {
    available.add('codex-appserver');
    available.add('dsh-acp');
    const agents = await detectAgents();
    expect(agents.map((agent) => [agent.id, agent.installed])).toEqual([
      ['codex', true], ['deepseek', true], ['claude', false], ['cursor', false],
    ]);
    const codex = agents.find((a) => a.id === 'codex')!;
    expect(codex.installed).toBe(true);
    expect(codex.backends).toHaveLength(1);
    expect(codex.backends[0]!.backendId).toBe('codex-appserver');
    expect(codex.backends[0]!.available).toBe(true);
    // external-cli 基线，绝不出「一键下载」信号
    expect(codex.backends[0]!.installable).toBe(false);
  });

  it('Codex 和 Harness 手动安装，Claude 可按需下载', async () => {
    const agents = await detectAgents();
    expect(agents.every((agent) => !agent.installed)).toBe(true);
    const codex = agents.find((a) => a.id === 'codex')!;
    expect(codex.backends[0]!.available).toBe(false);
    expect(codex.backends[0]!.installable).toBe(false);
    expect(agents.find((a) => a.id === 'deepseek')?.backends[0]?.installable).toBe(false);
    expect(agents.find((a) => a.id === 'claude')?.backends[0]?.installable).toBe(true);
  });
});

describe('ensureAnyAgent：agent 可用即放行；都无也不阻塞', () => {
  beforeEach(() => vi.resetModules()); // 每次模拟一个尚未缓存体检结果的进程。

  it('codex 可用 → 放行 true', async () => {
    available.add('codex-appserver');
    const { ensureAnyAgent } = await import('../src/bot/onboarding');
    expect(await ensureAnyAgent()).toBe(true);
  });

  it('都无 → 仍放行 true（告警但不阻塞，Web 引导下载）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ensureAnyAgent } = await import('../src/bot/onboarding');
    expect(await ensureAnyAgent()).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('尚无可用 Agent'));
  });
});
