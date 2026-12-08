import type { ChildProcess } from 'node:child_process';
import { spawnProcess } from '../platform/spawn';
import { clearServicePid, recordServicePid, SERVICE_ENV_FLAG } from '../service/win-startup';
import { log } from '../core/logger';
import { activeBots, loadBots, type BotEntry } from '../config/bots';
import { acquireSingleInstanceLock, BridgeAlreadyRunningError } from '../core/single-instance';
import { createAdminIpcCaller, type AdminIpcCaller } from '../admin/ipc';
import { AdminWriteError } from '../admin/ops';
import { createAdminService } from '../admin/service';
import { installBackendDep, uninstallBackendDep } from '../agent';
import { spawnDaemonControl } from '../cli/commands/daemon-control';
import { mountWebConsole } from '../web/mount';
import type { BridgeHandle } from './bridge';

/**
 * Owns the Web console and the hosted bots in every startup mode. A single
 * existing bot may live in the host process. Additional bots get independent
 * child processes, with backoff on failure and IPC for status and admin writes.
 *
 * Children inherit the supervisor's CLI entry (`process.argv[1]`) so this works
 * identically for a global install, npx, and a local `./bin` checkout.
 *
 * Web 控制台（第二棒）：supervisor 是 bot 聚合点，全局控制台挂在这里（子进程
 * 检测到 'ipc' stdio 就不再各自挂）。读路径直读各 bot 目录的文件快照；写操作与
 * 实时连接状态转发到持有项目和会话的进程。
 */

const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** A child that stays up at least this long resets its backoff to the minimum. */
const HEALTHY_UPTIME_MS = 60_000;
/** Grace period for children to exit on a signal before we SIGKILL them. */
const SHUTDOWN_GRACE_MS = 8_000;

interface Child {
  bot: BotEntry;
  proc?: ChildProcess;
  backoffMs: number;
  restartTimer?: NodeJS.Timeout;
  startedAt: number;
  /** 管理面 IPC（写转发 + 实时状态查询）；子进程重启换新实例，旧在途请求由
   * rejectAll 收尾，绝不悬挂 Web 请求。 */
  ipc?: AdminIpcCaller;
}

interface LocalBot {
  appId: string;
  handle: BridgeHandle;
  releaseLock: () => void;
}

/** 实时状态查询（{kind:'status'}）的短超时：/api/state 是 5s 轮询，不能被一个
 * 假死子进程拖住整页——超时按 connection:'unknown' 渲染。 */
const STATUS_IPC_TIMEOUT_MS = 2_000;

export async function runSupervisor(bots: BotEntry[], localBot?: LocalBot): Promise<void> {
  const supervisorStartedAt = Date.now();
  const entry = process.argv[1];
  if (!entry) throw new Error('supervisor: 无法解析 CLI 入口（process.argv[1] 为空）');
  const cliEntry = entry;

  // 空活跃集是首次安装/引导控制台。仍需占位，避免两个空 supervisor 同时开控制台；
  // bot 注册后会在本进程里热启动，不再依赖服务管理器重启。
  const onboarding = bots.length === 0 && !localBot;
  let releaseOnboardingLock: (() => void) | undefined;
  if (onboarding) {
    try {
      releaseOnboardingLock = acquireSingleInstanceLock('__onboarding__');
    } catch (err) {
      if (err instanceof BridgeAlreadyRunningError) {
        clearServicePid();
        console.error(`✗ ${err.message}`);
        process.exitCode = 1;
        return;
      }
      throw err;
    }
  }

  // The host owns service.pid on Windows. runSingle already recorded it when
  // the existing bot runs in this process.
  if (!localBot) recordServicePid();

  // Children must NOT record service.pid (that's the supervisor's job on Windows).
  // Strip the flag from a COPY of the env (not process.env — mutating that would
  // also disable the supervisor's own exit-time clearServicePid) so the flag is
  // absent only for children and recordServicePid no-ops in them.
  const childEnv = { ...process.env };
  delete childEnv[SERVICE_ENV_FLAG];

  let shuttingDown = false;
  const children = new Map<string, Child>();

  if (onboarding) {
    console.log('\n还没有活跃机器人，已进入引导控制台；扫码创建后会立即启动。');
  } else if (bots.length > 0) {
    console.log(`\n正在启动 ${bots.length} 个机器人（各自独立进程）：`);
    for (const b of bots) console.log(`  • ${b.name}  (${b.appId})  [${b.tenant}]`);
    console.log('Ctrl+C 退出（关闭全部）。\n');
  }

  const prefixPipe = (name: string, src: NodeJS.ReadableStream | null, dst: NodeJS.WriteStream): void => {
    if (!src) return;
    let buf = '';
    src.setEncoding('utf8');
    src.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        dst.write(`\x1b[2m[${name}]\x1b[0m ${line}\n`);
      }
    });
    src.on('end', () => {
      if (buf) dst.write(`\x1b[2m[${name}]\x1b[0m ${buf}\n`);
    });
  };

  function scheduleRestart(c: Child, code: number | null, signal: NodeJS.Signals | null): void {
    if (shuttingDown) return;
    if (Date.now() - c.startedAt >= HEALTHY_UPTIME_MS) c.backoffMs = BACKOFF_MIN_MS;
    const wait = c.backoffMs;
    c.backoffMs = Math.min(c.backoffMs * 2, BACKOFF_MAX_MS);
    log.warn('supervisor', 'child-retry', { bot: c.bot.name, appId: c.bot.appId, code, signal, restartInMs: wait });
    c.restartTimer = setTimeout(() => {
      c.restartTimer = undefined;
      spawnChild(c);
    }, wait);
  }

  function spawnChild(c: Child): void {
    if (shuttingDown) return;
    c.startedAt = Date.now();
    let proc: ChildProcess;
    try {
      proc = spawnProcess(process.execPath, [cliEntry, 'run', '--bot', c.bot.appId], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: childEnv,
      });
    } catch (err) {
      log.fail('supervisor', err, { appId: c.bot.appId, phase: 'spawn' });
      scheduleRestart(c, null, null);
      return;
    }
    c.proc = proc;
    const ipc = createAdminIpcCaller((msg) => {
      // connected=false 才算通道关闭；send 返回 false 还可能只是背压（消息仍会
      // 送达），不能据此误拒——真丢失由 caller 的超时兜底。
      if (!proc.connected) throw new Error('IPC 通道已关闭');
      proc.send(msg, (err) => {
        if (err) ipc.rejectAll(err.message);
      });
    });
    c.ipc = ipc;
    proc.on('message', ipc.onMessage);
    log.info('supervisor', 'child-start', { bot: c.bot.name, appId: c.bot.appId, pid: proc.pid ?? null });
    prefixPipe(c.bot.name, proc.stdout, process.stdout);
    prefixPipe(c.bot.name, proc.stderr, process.stderr);

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (c.proc !== proc) return; // 启动失败可能只触发 error，避免重复安排重试。
      c.proc = undefined;
      c.ipc = undefined;
      ipc.rejectAll(`机器人「${c.bot.name}」进程已退出`);
      scheduleRestart(c, code, signal);
    };
    proc.once('exit', onExit);
    proc.on('error', (err) => {
      log.fail('supervisor', err, { appId: c.bot.appId, phase: proc.pid ? 'child-process' : 'spawn' });
      if (!proc.pid) onExit(null, null);
    });
  }

  function addChild(bot: BotEntry): void {
    if (shuttingDown || bot.appId === localBot?.appId || children.has(bot.appId)) return;
    const child: Child = { bot, backoffMs: BACKOFF_MIN_MS, startedAt: 0 };
    children.set(bot.appId, child);
    spawnChild(child);
  }

  const startRegisteredBot = async (appId: string): Promise<void> => {
    // 注册流程先写完凭据与活跃列表，子进程可从各自的配置目录启动。
    const bot = activeBots(await loadBots()).find((entry) => entry.appId === appId);
    if (bot) addChild(bot);
  };

  for (const bot of bots) addChild(bot);

  // ── 全局 Web 控制台（多 bot 聚合）─────────────────────────────────────────
  // 读 = 各 bot 目录文件快照（显式路径，不切全局目录）；写 + 实时连接状态 =
  // IPC 转发给对应子进程（崩溃重启窗口内明确拒绝，绝不静默丢写）。
  const webConsole = await mountWebConsole(
    createAdminService({
      executeWrite: async (botId, op) => {
        if (botId === localBot?.appId) return localBot.handle.adminExecute(op);
        const c = children.get(botId);
        if (!c) throw new AdminWriteError(`机器人「${botId}」不在本次启动的活跃集里（先 \`bot use\` 勾选后重启）。`);
        if (!c.proc || !c.ipc) throw new AdminWriteError(`机器人「${c.bot.name}」进程未在运行（崩溃重启中），稍后重试。`);
        await c.ipc.call(op);
      },
      liveStatus: async (botId) => {
        if (botId === localBot?.appId) {
          return {
            running: true,
            pid: process.pid,
            startedAt: supervisorStartedAt,
            connection: localBot.handle.channel.getConnectionStatus?.()?.state ?? 'unknown',
          };
        }
        const c = children.get(botId);
        if (!c?.proc?.pid || !c.ipc) return undefined; // 无子进程时回退锁文件检测。
        const proc = c.proc;
        const r = (await c.ipc.call({ kind: 'status' }, STATUS_IPC_TIMEOUT_MS).catch(() => undefined)) as
          | { connection?: string }
          | undefined;
        if (c.proc !== proc) return undefined;
        return {
          running: true,
          pid: proc.pid,
          startedAt: c.startedAt,
          connection: r?.connection ?? 'unknown',
        };
      },
      daemonStartedAt: supervisorStartedAt,
      // 扫码成功后只启动新 bot 子进程；已有 bot 和当前控制台保持运行。
      postRegister: startRegisteredBot,
      // 生命周期操作由独立 helper 执行，当前进程退出后它可继续完成重启或升级。
      restartDaemon: () => spawnDaemonControl('restart'),
      applyUpdate: () => spawnDaemonControl('update'),
      stopDaemon: () => spawnDaemonControl('stop'),
      // 按需后端安装在 daemon 进程内直跑（owns runtime，装完即能解析加载）。
      installBackend: installBackendDep,
      uninstallBackend: uninstallBackendDep,
    }),
  );
  if (onboarding && !webConsole) {
    releaseOnboardingLock?.();
    clearServicePid();
    console.error('✗ Web 控制台未能启动，无法进入引导。');
    process.exitCode = 1;
    return;
  }
  if (webConsole) {
    if (process.stdout.isTTY) {
      // 含 token 的 URL 只在前台 TTY 打印（后台 stdout 会落盘成日志，token 不进
      // 日志——后台用 `web` 命令经 0600 发现文件跳转）。
      console.log(`🌐 Web 控制台：${webConsole.url}\n`);
    } else {
      console.log(`🌐 Web 控制台已内嵌启动（127.0.0.1:${webConsole.port}）：运行 \`feishu-codex-bridge web\` 获取登录链接。`);
    }
  }

  await new Promise<void>((resolve) => {
    const stop = (sig: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`\n收到 ${sig}，正在关闭全部机器人…`);
      const stoppingChildren = [...children.values()].map((c) => {
        clearTimeout(c.restartTimer);
        if (c.proc?.pid) return stopChild(c.proc);
      });
      void Promise.allSettled([webConsole?.close(), localBot?.handle.shutdown(), ...stoppingChildren]).then(() => {
        releaseOnboardingLock?.();
        localBot?.releaseLock();
        resolve();
      });
    };
    for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => stop(sig));
  });

  process.exit(0);
}

function stopChild(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      proc.removeListener('exit', done);
      proc.kill('SIGKILL');
      resolve();
    }, SHUTDOWN_GRACE_MS);
    function done(): void {
      clearTimeout(deadline);
      resolve();
    }
    proc.once('exit', done);
    // IPC 断开让子进程跨平台自行关闭连接和会话。
    if (proc.connected) proc.disconnect();
  });
}
