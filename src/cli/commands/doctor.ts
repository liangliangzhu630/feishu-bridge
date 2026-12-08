import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { paths, useBotDir } from '../../config/paths';
import { ensureRegistry, currentBot } from '../../config/bots';
import { loadConfig } from '../../config/store';
import { isComplete } from '../../config/schema';
import { resolveAppSecret } from '../../config/secret-resolver';
import { buildEventConfigUrl } from '../../config/scopes';
import { diagnoseEventSubscription, summarizeEventDiagnosis } from '../../utils/event-diagnosis';
import { getStartupPreflight } from '../../startup/preflight';
import { spawnProcessSync } from '../../platform/spawn';
import { backgroundServiceAvailability } from '../../service/adapter';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** true = 降级告警（⚠️，不计入失败数）——如缺可选 scope 导致事件订阅查不了。 */
  warn?: boolean;
}

/**
 * `feishu-codex-bridge doctor` — local startup preflight plus Feishu configuration checks.
 */
export async function runDoctor(): Promise<void> {
  const checks: Check[] = [];
  const preflight = await getStartupPreflight({ force: true });

  checks.push({
    name: 'Node.js',
    ok: preflight.nodeOk,
    detail: preflight.nodeOk
      ? `${preflight.nodeVersion}（最低 20）`
      : `${preflight.nodeVersion}（需要 Node.js 20 或更高版本）`,
  });
  const knownPlatform = ['darwin', 'win32', 'linux'].includes(preflight.platform);
  checks.push({
    name: '运行平台',
    ok: knownPlatform,
    warn: !knownPlatform,
    detail: `${preflight.platform}/${preflight.arch}${knownPlatform ? '' : '（后台服务未适配；可尝试前台 run）'}`,
  });
  const service = backgroundServiceAvailability();
  checks.push({
    name: '后台服务',
    ok: service.available,
    warn: !service.available,
    detail: service.available ? service.platformName ?? '可用' : service.hint ?? '不可用；可前台运行',
  });

  for (const backend of preflight.backends) {
    const details = backend.available
      ? [backend.version, backend.location, backend.isDefault ? '自动选择' : undefined, backend.hint]
          .filter(Boolean)
          .join('；') || '运行时可用'
      : [backend.hint, backend.installCmd].filter(Boolean).join('；') || '未检测到';
    checks.push({
      name: `Agent ${backend.name}`,
      ok: backend.available,
      warn: !backend.available && preflight.anyBackendAvailable,
      detail: details,
    });
  }
  if (!preflight.anyBackendAvailable) {
    checks.push({
      name: 'Agent 就绪',
      ok: false,
      detail: '尚无可用 Agent。先安装并登录至少一个后端，再发起任务。',
    });
  } else {
    checks.push({
      name: '默认 Agent',
      ok: true,
      detail: preflight.backends.find((backend) => backend.id === preflight.defaultBackend)?.name ?? preflight.defaultBackend,
    });
  }

  // Codex auth.json is only a presence signal; the first app-server request is the real auth check.
  if (preflight.backends.some((backend) => backend.id === 'codex-appserver' && backend.available)) {
    const codexAuth = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json');
    checks.push({
      name: 'Codex 登录',
      ok: true,
      warn: true,
      detail: existsSync(codexAuth)
        ? '检测到凭据文件；有效性将在首次请求时确认'
        : '未检测到 auth.json；如首次请求提示未登录，请运行 `codex login`',
    });
  }

  // lark-cli
  const larkVer = tryExec('lark-cli', ['--version']);
  checks.push(
    larkVer
      ? { name: 'lark-cli', ok: true, detail: larkVer }
      : { name: 'lark-cli', ok: false, warn: true, detail: 'PATH 中未找到（扫码 onboarding 会尝试使用私有安装）' },
  );

  // bridge config — resolve the current bot (migrating a legacy flat install)
  // and check ITS config dir, not the top-level one.
  const reg = await ensureRegistry();
  const cur = currentBot(reg);
  if (cur) useBotDir(cur.appId);
  if (cur && existsSync(paths.configFile)) {
    checks.push({
      name: 'bridge 配置',
      ok: true,
      detail: `当前机器人「${cur.name}」(${cur.appId})  共 ${reg.bots.length} 个`,
    });
  } else if (cur) {
    checks.push({ name: 'bridge 配置', ok: false, detail: `配置文件缺失：${paths.configFile}` });
  } else {
    checks.push({
      name: 'bridge 配置',
      ok: false,
      detail: '未配置，运行 `feishu-codex-bridge run`（或 `bot init`）扫码创建',
    });
  }

  // 事件订阅 — 版本信息 API 三态诊断（从未发布版本 / 缺 im.message.receive_v1 /
  // 配置齐全）。缺 scope / 网络不通 → warn 降级（⚠️，不计失败、不挡 exit code）。
  if (cur && existsSync(paths.configFile)) {
    checks.push(await checkEventSubscription());
  }

  // render
  console.log('\n🩺 feishu-codex-bridge 自检\n');
  for (const c of checks) {
    const icon = c.warn ? '⚠️' : c.ok ? '✅' : '❌';
    console.log(`  ${icon} ${c.name.padEnd(16)} ${c.detail}`);
  }
  const failed = checks.filter((c) => !c.ok && !c.warn).length;
  console.log(`\n${failed === 0 ? '全部通过 ✓' : `${failed} 项需处理`}\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

/** 当前机器人的事件订阅诊断（useBotDir 已切到该 bot 的配置目录）。 */
async function checkEventSubscription(): Promise<Check> {
  const name = '事件订阅';
  try {
    const cfg = await loadConfig();
    if (!isComplete(cfg)) return { name, ok: true, warn: true, detail: '配置缺失，跳过检测' };
    const { app } = cfg.accounts;
    const secret = await resolveAppSecret(cfg);
    const d = await diagnoseEventSubscription(app.id, secret, app.tenant);
    const summary = summarizeEventDiagnosis(d);
    switch (d.state) {
      case 'ok': {
        const opt = d.missingOptional?.length ? `（可选事件未订阅：${d.missingOptional.join('、')}）` : '';
        return { name, ok: true, detail: `${summary}${opt}` };
      }
      case 'unchecked':
        // 优雅降级：多半是没开通「获取应用版本信息」scope —— 提示但不算失败。
        return { name, ok: true, warn: true, detail: `${summary}；开通 application:application.app_version:readonly 后可自动检测` };
      default:
        return { name, ok: false, detail: `${summary}；去 ${buildEventConfigUrl(app.id, app.tenant)} 配置后发布版本` };
    }
  } catch (err) {
    return { name, ok: true, warn: true, detail: `未能检测（${err instanceof Error ? err.message : String(err)}）` };
  }
}

function tryExec(cmd: string, args: string[]): string | null {
  try {
    // cross-spawn so a Windows `.cmd` shim (e.g. lark-cli.cmd) resolves instead
    // of being reported as "not found".
    const res = spawnProcessSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (res.status !== 0 || typeof res.stdout !== 'string') return null;
    return res.stdout.trim();
  } catch {
    return null;
  }
}
