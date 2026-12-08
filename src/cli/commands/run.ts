import { ensureAnyAgent, ensureOnboarded, announceEventsWhenLive } from '../../bot/onboarding';
import { startBridge, type BridgeHandle } from '../../bot/bridge';
import { runSupervisor } from '../../bot/supervisor';
import { acquireSingleInstanceLock, BridgeAlreadyRunningError } from '../../core/single-instance';
import { refuseIfMigrated } from '../../core/vonvon-migration';
import { sendVonvonNoticeOnce } from '../../core/vonvon-notice';
import { LAUNCHD_LABEL, statusLaunchd, uninstallLaunchd } from '../../service/launchd';
import { clearServicePid, recordServicePid } from '../../service/win-startup';
import { activeBots, ensureRegistry } from '../../config/bots';
import { log } from '../../core/logger';
import { createAdminIpcResponder } from '../../admin/ipc';

/**
 * `run` — foreground long-connection bot(s).
 *
 * A single bot still runs in the calling process, with its original startup
 * checks and lock handling. The console can add children in any mode.
 *
 * 入口先看 Vonvon Bot 的迁移标记（早于向导、bot 配置和单实例锁）：bot 已经迁走就
 * 拒绝启动。监督子进程（`run --bot`）和 launchd 拉起的 `run` 同样走这里。
 */
export async function runRun(botName?: string): Promise<void> {
  const blocked = refuseIfMigrated('run');
  if (blocked) {
    // 只有确认标记在才卸服务；读不清标记（权限、EIO）可能只是暂时的，卸掉就再也不会自启了。
    if (blocked.kind === 'migrated') await unloadLaunchdJobAfterRefusal(MIGRATED_UNLOAD_NOTE);
    return;
  }

  if (!(await ensureAnyAgent())) {
    process.exitCode = 1;
    return;
  }

  if (botName) {
    await runSingle(botName);
    return;
  }

  const reg = await ensureRegistry();
  const active = activeBots(reg);
  if (active.length === 1) {
    await runSingle(active[0]!.appId);
    return;
  }
  if (reg.bots.length === 0 && process.stdout.isTTY) {
    await runSingle();
    return;
  }
  // With no active bots, the same console can start the first bot after a Web scan.
  await runSupervisor(active);
}

/**
 * 本进程是不是 launchd 服务拉起的：launchd 给它起的进程设了 `XPC_SERVICE_NAME`（等于
 * 服务标签）；万一这个变量没带上，再问 launchd 这个服务的 pid 是不是自己。在终端里手动
 * `run` 两条都不成立。
 */
function isLaunchdJob(): boolean {
  if (process.platform !== 'darwin') return false;
  if (process.env.XPC_SERVICE_NAME === LAUNCHD_LABEL) return true;
  try {
    return statusLaunchd().pid === String(process.pid);
  } catch {
    return false;
  }
}

/** launchd 拉起的 `run` 因为迁移标记被拒后，卸掉服务时打印的说明。 */
const MIGRATED_UNLOAD_NOTE =
  '  bridge 的后台服务正在卸载，不会再被反复拉起。要回到 bridge：先在 Vonvon Bot 里移除这些 Bot（只停用不行），' +
  '再删掉标记文件，然后重新运行 `feishu-codex-bridge start`。';

/** launchd 拉起的 `run` 因为 Vonvon Bot 占着锁被拒后，卸掉服务时打印的说明。 */
const LOCK_UNLOAD_NOTE =
  '  bridge 的后台服务正在卸载，不会再被反复拉起；在 Vonvon Bot 里移除这个 Bot 后，重新运行 `feishu-codex-bridge start` 即可恢复。';

/**
 * 被 launchd 拉起的 `run` 因为迁移标记、或者 Vonvon Bot 占着锁而拒绝启动后，把 launchd
 * 服务一并卸掉。plist 里 `KeepAlive` 是 true：只退出的话 launchd 每隔十几秒就拉起一次、
 * 被拒一次，日志被刷屏（还会每轮向飞书校验一次凭据）。做法和 `stop` 一样
 * （`uninstallLaunchd`：删 plist、bootout 卸载），所以重新登录后也不会再自启；要回到
 * bridge 的人先在 Vonvon Bot 里移除 Bot（只停用它仍占着锁），再重新 `start`。在终端里手动
 * `run` 被拒时不碰任何服务。bootout 会把本进程一起带走，所以提示必须先打印、卸载放最后。
 */
async function unloadLaunchdJobAfterRefusal(note: string): Promise<void> {
  if (!isLaunchdJob()) return;
  console.error(note);
  log.info('run', 'refused-unload-launchd');
  try {
    await uninstallLaunchd();
  } catch (err) {
    log.fail('run', err, { phase: 'refused-unload-launchd' });
  }
}

/** Run one bot, either as the host or as a supervisor-managed worker. */
async function runSingle(botName?: string): Promise<void> {
  const ready = await ensureOnboarded({ allowCreate: !botName, bot: botName });
  if (!ready) {
    process.exitCode = 1;
    return;
  }
  const { cfg, secret } = ready;

  // Refuse to run alongside another bridge for the same app — two long
  // connections split card callbacks and make buttons flaky (see module doc).
  let releaseLock: () => void;
  try {
    releaseLock = acquireSingleInstanceLock(cfg.accounts.app.id);
  } catch (err) {
    if (err instanceof BridgeAlreadyRunningError) {
      // startNow (Windows service) eagerly wrote our pid to service.pid before we
      // lost the lock — drop it so it doesn't linger as a dead pid (no-op unless
      // service.pid still points at us; the live winner keeps its own).
      clearServicePid();
      console.error(`✗ ${err.message}`);
      log.info('run', 'already-running', { pid: err.pid, holder: err.holder });
      process.exitCode = 1;
      // Vonvon Bot 导入过这个 bot 之后会一直占着锁，被拉起的 `run` 自己退出就没有尽头：
      // KeepAlive 每十几秒拉起一次。launchd 单进程服务这里一并卸掉；supervisor 的子进程
      // （有 IPC 通道）不动，卸了会把同一个服务里别的 bot 一起带走，supervisor 自己有退避。
      if (err.holder === 'vonvon-bot' && !process.send) await unloadLaunchdJobAfterRefusal(LOCK_UNLOAD_NOTE);
      return;
    }
    throw err;
  }

  // If launched as the Windows background service, publish our PID so
  // `status`/`stop` can find us (no-op for a foreground run / other platforms /
  // a supervised child, whose service env flag the supervisor strips).
  recordServicePid();

  const fallbackCwd = process.env.FEISHU_CODEX_CWD || process.cwd();
  console.log('\n正在启动长连接 bot…');
  console.log('私聊我 `/new <名>` 建项目；在项目群里 @我 干活。Ctrl+C 退出。\n');
  let handle: BridgeHandle;
  try {
    handle = await startBridge({ cfg, appSecret: secret, fallbackCwd });
  } catch (err) {
    releaseLock();
    clearServicePid();
    throw err;
  }
  // 配置长连接需要 bridge 在线，启动后继续检查用户发布的订阅更新。
  void announceEventsWhenLive(ready);
  // macOS 上第一次成功启动时，给主人私聊一次 Vonvon Bot 推荐。不等它、不会抛，失败只记日志。
  void sendVonvonNoticeOnce({ cfg, channel: handle.channel });

  if (!process.send) {
    await runSupervisor([], { appId: cfg.accounts.app.id, handle, releaseLock });
    return;
  }

  // 子进程只接 IPC。项目写操作在持有项目与会话的进程内执行。
  const respond = createAdminIpcResponder(
    async (op) => {
      if (op.kind === 'status') {
        return { connection: handle.channel.getConnectionStatus?.()?.state ?? 'unknown' };
      }
      await handle.adminExecute(op);
      return { done: true };
    },
    (msg) => {
      if (process.connected) process.send?.(msg, () => undefined);
    },
  );
  process.on('message', respond);

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    void handle.shutdown()
      .catch((err) => log.fail('run', err, { phase: 'shutdown' }))
      .finally(() => {
        releaseLock();
        process.exit(0);
      });
  };
  for (const event of ['SIGINT', 'SIGTERM', 'disconnect'] as const) process.once(event, stop);
  if (!process.connected) stop();

  // keep the process alive; the WS connection drives everything.
  await new Promise<never>(() => {});
}
