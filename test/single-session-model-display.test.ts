import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedMessage } from '@larksuiteoapi/node-sdk';
import type { AgentEvent, AgentInput, TurnOptions } from '../src/agent/types';

const fake = vi.hoisted(() => ({
  record: undefined as any,
  getProjectByChatId: vi.fn(),
  joinExistingGroup: vi.fn(),
  backend: { capabilities: { steer: true }, id: 'codex-appserver', listModels: vi.fn(async () => []), resumeThread: vi.fn(), startThread: vi.fn() },
  final: vi.fn(async () => true),
  createCard: vi.fn(async () => 'card'),
  send: vi.fn(async () => ({})),
  log: { info: vi.fn(), warn: vi.fn(), fail: vi.fn() },
}));
vi.mock('../src/core/logger', () => ({ log: fake.log, withTrace: (_ctx: unknown, fn: () => unknown) => fn() }));
vi.mock('../src/agent', async (original) => ({ ...await original<object>(), createBackend: () => fake.backend }));
vi.mock('../src/project/registry', async (original) => ({
  ...await original<object>(),
  getProjectByChatId: fake.getProjectByChatId,
}));
vi.mock('../src/project/lifecycle', async (original) => ({ ...await original<object>(), joinExistingGroup: fake.joinExistingGroup }));
vi.mock('../src/bot/session-store', async (original) => ({
  ...await original<object>(),
  getSession: async () => fake.record,
  patchSession: async (_key: string, patch: object) => { Object.assign(fake.record, patch); },
  upsertSession: async (record: object) => { fake.record = record; },
}));
vi.mock('../src/bot/session-title-coordinator', () => ({
  SessionTitleCoordinator: class { startRecovery() {} async register() {} async shutdown() {} },
}));
vi.mock('../src/card/run-card-stream', () => ({
  RunCardStream: class {
    create = fake.createCard;
    getCardId() { return 'card_entity'; }
    async updateElement() { return true; }
    streamCoalesced() {}
    async drain() {}
    setImageWorker() {}
    async settleImages() { return new Map(); }
    updateCard = fake.final;
    finalizeCard = fake.final;
    stats() { return { pushCount: 0, cardPushes: 0, elPushes: 0, totalRttMs: 0, maxRttMs: 0 }; }
  },
}));
import { createOrchestrator } from '../src/bot/handle-message';
import type { AppConfig } from '../src/config/schema';
import type { Project } from '../src/project/registry';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function thread(reply?: string) {
  const turns: ReturnType<typeof deferred<void>>[] = [];
  const consumed: AgentInput[] = [];
  const options: (TurnOptions | undefined)[] = [];
  const t = {
    sessionId: 'host', isAlive: () => true,
    close: vi.fn(async () => { for (const turn of turns) turn.resolve(); }),
    abort: vi.fn(async () => undefined),
    steer: vi.fn(async (_input: AgentInput, _id: string): Promise<void> => undefined),
    runStreamed(input: AgentInput, turn?: TurnOptions) {
      consumed.push(input);
      options.push(turn);
      const end = deferred<void>();
      const id = `turn-${turns.push(end)}`;
      return {
        turnId: () => id, // deliberately keep backend ID stale during final-card I/O
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield { type: 'turn_started', turnId: id };
          await end.promise;
          if (reply) yield { type: 'text', itemId: id, text: reply };
          yield { type: 'done', turnId: id };
        })(),
      };
    },
  };
  return { t, turns, consumed, options };
}
let orchestrator: ReturnType<typeof createOrchestrator>;
let seq = 0;
function message(text: string): NormalizedMessage {
  return { messageId: `msg-${++seq}`, chatId: 'chat', chatType: 'group', threadId: 'topic',
    content: text, senderId: 'owner', senderName: 'Owner', mentionedBot: true, createTime: Date.now(), rawContentType: 'text', resources: [], mentions: [], mentionAll: false };
}
function setup(showModel: 'off' | 'running' | 'always' = 'always', defaultProjectBackend?: string, newProjectDefaults?: NonNullable<AppConfig['preferences']>['newProjectDefaults']) {
  const cfg: AppConfig = { accounts: { app: { id: 'app', secret: 'test', tenant: 'feishu' } }, preferences: { showModel, defaultProjectBackend, newProjectDefaults, access: { ownerOpenId: 'owner' }, completionReminder: { mode: 'manual' } } };
  const channel = { send: fake.send, rawClient: { im: { v1: { messageReaction: {
    create: async () => ({ data: {} }), delete: async () => ({}),
  } } } } };
  orchestrator = createOrchestrator(channel as never, cfg, '/test');
  return orchestrator;
}
beforeEach(() => {
  vi.clearAllMocks();
  fake.record = undefined;
  fake.getProjectByChatId.mockReset().mockResolvedValue({
    name: 'test', chatId: 'chat', cwd: '/test', kind: 'single', defaultModel: 'chosen-model', defaultEffort: 'xhigh',
  });
  fake.joinExistingGroup.mockReset();
  fake.backend.listModels.mockResolvedValue([{ id: 'chosen-model', displayName: 'Chosen', description: '', supportedEfforts: ['medium', 'xhigh'], defaultEffort: 'medium', isDefault: true, hidden: false }] as never);
  fake.backend.capabilities.steer = true;
  fake.final.mockReset().mockResolvedValue(true);
  fake.createCard.mockReset().mockResolvedValue('card');
  fake.send.mockReset().mockResolvedValue({});
  fake.backend.resumeThread.mockReset();
  fake.backend.startThread.mockReset();
});
afterEach(async () => {
  await orchestrator?.shutdown();
});
const until = (check: () => void) => vi.waitFor(check);

describe('Feishu group auto-binding', () => {
  it('shares the first binding and delivers both concurrent messages', async () => {
    const binding = deferred<Project>();
    const run = thread();
    fake.getProjectByChatId.mockResolvedValue(undefined);
    fake.joinExistingGroup.mockRejectedValue(new Error('already bound')).mockReturnValueOnce(binding.promise);
    fake.backend.startThread.mockResolvedValue({ ...run.t, supportsSteer: false });
    const bot = setup();

    const incoming = Promise.all([bot.onMessage(message('first prompt')), bot.onMessage(message('second prompt'))]);
    await until(() => expect(fake.joinExistingGroup).toHaveBeenCalled());
    binding.resolve({ name: '群-chat', chatId: 'chat', cwd: '/test', blank: true, createdAt: 1, kind: 'multi', mode: 'qa' });
    await incoming;

    expect(fake.joinExistingGroup).toHaveBeenCalledTimes(1);
    await until(() => expect(run.consumed[0]?.text).toContain('first prompt'));
    run.turns[0]!.resolve();
    await until(() => expect(run.consumed[1]?.text).toContain('second prompt'));
    run.turns[1]!.resolve();
  });
});

describe('Feishu private chat', () => {
  it('creates an administrator’s first Claude private project in full mode', async () => {
    const run = thread('CLAUDE_DM_OK');
    fake.getProjectByChatId.mockResolvedValue(undefined);
    fake.joinExistingGroup.mockImplementation(async (_channel, input) => ({...input, cwd: '/test'}));
    fake.backend.startThread.mockResolvedValue(run.t);
    const bot = setup('always', 'claude-agent', { mode: 'full', network: true });
    await bot.onMessage({ ...message('请回复 OK'), chatType: 'p2p', threadId: undefined });
    await until(() => expect(run.consumed).toHaveLength(1));
    expect(fake.joinExistingGroup).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      backend: 'claude-agent', mode: 'full', network: true, addedBy: 'owner',
    }));
    expect(fake.backend.startThread).toHaveBeenCalledWith(expect.objectContaining({mode: 'full', network: true}));
    run.turns[0]!.resolve();
    await until(() => expect(JSON.stringify(fake.final.mock.calls)).toContain('CLAUDE_DM_OK'));
  });

  it('starts an agent turn and finalizes the reply for the original message', async () => {
    const run = thread('PRIVATE_REPLY_OK');
    fake.backend.startThread.mockResolvedValue(run.t);
    const bot = setup();
    const incoming = { ...message('请回复 OK'), chatType: 'p2p' as const, threadId: undefined, mentionedBot: false };
    await bot.onMessage(incoming);
    await until(() => expect(run.consumed[0]?.text).toContain('请回复 OK'));
    expect(fake.record).toMatchObject({ chatId: incoming.chatId, threadId: incoming.chatId });
    expect(JSON.stringify(fake.createCard.mock.calls[0])).toContain(incoming.messageId);
    run.turns[0]!.resolve();
    await until(() => expect(JSON.stringify(fake.final.mock.calls)).toContain('PRIVATE_REPLY_OK'));
  });

  it('recreates a missing private agent session and delivers the original prompt', async () => {
    fake.record = { threadId:'chat', chatId:'chat', sessionId:'missing', backend:'codex-appserver',
      cwd:'/test', summary:'', model:'chosen-model' };
    const run = thread('RECOVERY_OK');
    fake.backend.resumeThread.mockRejectedValue(new Error('Claude session not found'));
    fake.backend.startThread.mockResolvedValue(run.t);
    const bot = setup();
    await bot.onMessage({ ...message('保留这条消息'), chatType:'p2p', threadId:undefined });
    await until(() => expect(run.consumed[0]?.text).toContain('保留这条消息'));
    expect(fake.record.sessionId).toBe('host');
    run.turns[0]!.resolve();
    await until(() => expect(JSON.stringify(fake.final.mock.calls)).toContain('RECOVERY_OK'));
  });

  it('starts a fresh session with project defaults when the saved backend was removed', async () => {
    fake.record = { threadId: 'chat', chatId: 'chat', sessionId: 'retired-session', backend: 'cursor-acp',
      cwd: '/test', summary: '', model: 'retired-model', effort: 'low' };
    const run = thread();
    fake.backend.startThread.mockResolvedValue(run.t);
    const bot = setup();
    await bot.onMessage(message('继续任务'));
    await until(() => expect(run.consumed[0]?.text).toContain('继续任务'));
    expect(fake.backend.resumeThread).not.toHaveBeenCalled();
    const selected = { model: 'chosen-model', effort: 'xhigh' };
    expect(fake.backend.startThread).toHaveBeenCalledWith(expect.objectContaining(selected));
    expect(fake.record).toMatchObject({ ...selected, backend: 'codex-appserver', sessionId: 'host' });
    run.turns[0]!.resolve();
  });

  it('rejects an untrusted private sender before any agent starts', async () => {
    const bot = setup();
    await bot.onMessage({ ...message('执行任务'), chatType: 'p2p', senderId: 'visitor', threadId: undefined });
    expect(fake.backend.startThread).not.toHaveBeenCalled();
    expect(fake.send).toHaveBeenCalledWith('chat', expect.objectContaining({ markdown: expect.stringContaining('仅管理员') }), expect.anything());
  });
});

describe('single-session model display', () => {
  it.each(['always', 'running', 'off'] as const)('passes and persists new session defaults with display=%s', async (display) => {
    const run = thread();
    fake.backend.startThread.mockResolvedValue(run.t);
    const o = setup(display);
    await o.onMessage(message('first'));
    await until(() => expect(fake.createCard).toHaveBeenCalledTimes(1));
    const selected = { model: 'chosen-model', effort: 'xhigh' };
    expect(fake.backend.startThread).toHaveBeenCalledWith(expect.objectContaining(selected));
    expect(run.options[0]).toEqual(selected);
    expect(fake.record).toMatchObject(selected);
    const running = JSON.stringify(fake.createCard.mock.calls[0]);
    expect(running.includes('chosen-model')).toBe(display !== 'off');
    if (display !== 'off') expect(running).toContain('极高');
    run.turns[0]!.resolve();
    await until(() => expect(fake.log.info).toHaveBeenCalledWith('card', 'final', expect.anything()));
    const terminal = JSON.stringify(fake.final.mock.calls.at(-1));
    expect(terminal.includes('chosen-model')).toBe(display === 'always');
    await o.onMessage(message('second'));
    await until(() => expect(run.options).toHaveLength(2));
    expect(run.options[1]).toEqual(selected);
    expect(fake.backend.startThread).toHaveBeenCalledTimes(1);
    run.turns[1]!.resolve();
  });

  it.each([false, true])('repairs missing metadata without replacing an existing selection (hasSelection=%s)', async (hasSelection) => {
    const selected = hasSelection ? { model: 'existing-model', effort: 'high' } : {};
    fake.record = { threadId: 'chat', chatId: 'chat', sessionId: 'host', backend: 'codex-appserver', cwd: '/test', summary: '', ...selected };
    const run = thread();
    fake.backend.resumeThread.mockResolvedValue(run.t);
    const o = setup();
    await o.onMessage(message('continue'));
    await until(() => expect(fake.createCard).toHaveBeenCalledTimes(1));
    const expected = hasSelection ? selected : { model: 'chosen-model', effort: 'xhigh' };
    expect(run.options[0]).toEqual(expected);
    expect(fake.record).toMatchObject(expected);
    expect(JSON.stringify(fake.createCard.mock.calls[0])).toContain(expected.model);
    run.turns[0]!.resolve();
  });
});
