import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminService } from '../src/admin/service';
import type { AdminIpcRequest } from '../src/admin/ipc';
import type { BotEntry } from '../src/config/bots';
import type { BridgeHandle } from '../src/bot/bridge';
import { runSupervisor } from '../src/bot/supervisor';

const mocks = vi.hoisted(() => ({
  loadBots: vi.fn(),
  register: vi.fn(),
  saveRegistration: vi.fn(),
  mount: vi.fn(),
  spawn: vi.fn(),
  daemonControl: vi.fn(),
  releaseLock: vi.fn(),
}));

vi.mock('../src/config/bots', async (original) => ({
  ...await original<typeof import('../src/config/bots')>(),
  loadBots: mocks.loadBots,
}));
vi.mock('../src/config/store', () => ({ loadConfig: async () => ({ preferences: { defaultProjectBackend: 'codex-appserver' } }) }));
vi.mock('../src/bot/wizard', () => ({ startRegistration: mocks.register }));
vi.mock('../src/bot/register-bot', () => ({ registerBotFromCredentials: mocks.saveRegistration }));
vi.mock('../src/web/mount', () => ({ mountWebConsole: mocks.mount }));
vi.mock('../src/platform/spawn', () => ({ spawnProcess: mocks.spawn }));
vi.mock('../src/cli/commands/daemon-control', () => ({ spawnDaemonControl: mocks.daemonControl }));
vi.mock('../src/service/win-startup', () => ({ recordServicePid: vi.fn(), SERVICE_ENV_FLAG: 'FEISHU_CODEX_BRIDGE_SERVICE' }));
vi.mock('../src/core/single-instance', () => ({ acquireSingleInstanceLock: () => mocks.releaseLock }));
vi.mock('../src/core/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), fail: vi.fn() } }));

class Worker extends EventEmitter {
  readonly stdout = null;
  readonly stderr = null;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  connected = true;

  constructor(readonly pid: number | undefined) { super(); }

  send(msg: AdminIpcRequest): void {
    this.emit('message', { fcb: 'fcb.admin.res', id: msg.id, ok: true, result: { connection: 'connected' } });
  }

  disconnect(): void {
    this.connected = false;
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }
}

function entry(suffix: string): BotEntry {
  return { appId: `cli_hot_${suffix}`, name: suffix, tenant: 'feishu', createdAt: 1, active: true };
}

const old = entry('old');
const oldSecond = entry('old_2');
const fresh = entry('fresh');
let service: AdminService;
let stop: (() => void) | undefined;
let nextPid: number;
let workers: Worker[];
const close = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  const once = process.once.bind(process);
  stop = undefined;
  vi.spyOn(process, 'once').mockImplementation((event, listener) => {
    if (event === 'SIGTERM') stop = listener;
    if (event === 'SIGTERM' || event === 'SIGINT') return process;
    return once(event, listener);
  });
  mocks.mount.mockImplementation(async (admin: AdminService) => {
    service = admin;
    return { port: 51847, url: 'http://127.0.0.1:51847/', close };
  });
  close.mockResolvedValue(undefined);
  mocks.register.mockResolvedValue({
    clientId: fresh.appId, clientSecret: 'test-secret', operatorOpenId: 'ou_test', tenant: 'feishu',
  });
  nextPid = 1000;
  workers = [];
  mocks.spawn.mockImplementation(() => {
    const child = new Worker(++nextPid);
    workers.push(child);
    return child;
  });
});

afterEach(() => vi.restoreAllMocks());

function mockRegistry(existing: BotEntry[]): void {
  let bots = existing;
  mocks.loadBots.mockImplementation(async () => ({ version: 1, current: bots[0]?.appId, bots }));
  mocks.saveRegistration.mockImplementation(async () => {
    bots = [...existing, fresh];
    return { ...fresh, ok: true };
  });
}

function register(backend: string) {
  return service.registerBotByQr({ defaultProjectBackend: backend, signal: new AbortController().signal, onQr: vi.fn() });
}

describe('Web QR registration starts the bot in the current Bridge', () => {
  it.each([
    { mode: 'empty', backend: 'codex-appserver', existing: [] },
    { mode: 'single', backend: 'claude-agent', existing: [old] },
    { mode: 'multiple', backend: 'dsh-acp', existing: [old, oldSecond] },
  ])('$mode host starts one $backend worker and keeps existing connections', async ({ mode, backend, existing }) => {
    mockRegistry(existing);
    const inline = mode === 'single';
    const shutdown = vi.fn(async () => undefined);
    const handle = {
      channel: { getConnectionStatus: () => ({ state: 'connected' }) },
      adminExecute: vi.fn(),
      shutdown,
    } as unknown as BridgeHandle;
    const running = inline
      ? runSupervisor([], { appId: old.appId, handle, releaseLock: mocks.releaseLock })
      : runSupervisor(existing);
    try {
      await vi.waitFor(() => expect(stop).toBeDefined());
      const before = await service.listBots();
      const spawnedBefore = mocks.spawn.mock.calls.length;

      await expect(register(backend)).resolves.toMatchObject({ ok: true, appId: fresh.appId });
      expect(mocks.saveRegistration).toHaveBeenCalledWith(expect.objectContaining({ defaultProjectBackend: backend }));
      expect(mocks.spawn).toHaveBeenLastCalledWith(
        process.execPath, [process.argv[1], 'run', '--bot', fresh.appId], expect.any(Object),
      );
      const online = await service.listBots();
      expect(online).toEqual(expect.arrayContaining(before));
      expect(online.find((bot) => bot.appId === fresh.appId)).toMatchObject({ running: true, connection: 'connected' });

      await register(backend); // Duplicate scan of the same App ID must not open a second connection.
      expect(mocks.spawn).toHaveBeenCalledTimes(spawnedBefore + 1);
      expect(mocks.daemonControl).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(shutdown).not.toHaveBeenCalled();
    } finally {
      stop?.();
      if (stop) await running;
    }
    expect(workers.every((child) => child.exitCode === 0)).toBe(true);
    if (inline) expect(shutdown).toHaveBeenCalledOnce();
  });

  it('retries when the OS reports a spawn error without an exit event', async () => {
    mockRegistry([]);
    vi.useFakeTimers();
    const failed = new Worker(undefined);
    mocks.spawn.mockReturnValueOnce(failed);
    const running = runSupervisor([]);
    try {
      await vi.waitFor(() => expect(stop).toBeDefined());
      await register('codex-appserver');
      failed.emit('error', new Error('spawn failed'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.spawn).toHaveBeenCalledTimes(2);
      expect((await service.listBots())[0]).toMatchObject({ running: true, connection: 'connected' });
    } finally {
      stop?.();
      if (stop) await running;
      vi.useRealTimers();
    }
  });
});
