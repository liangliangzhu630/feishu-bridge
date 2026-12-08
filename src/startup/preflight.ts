import { arch, platform } from 'node:os';
import { visibleCatalog } from '../agent/catalog';
import { detectAgents, pickDefaultBackend, type AgentRuntime } from '../agent/detect';

export interface StartupBackendCheck {
  id: string;
  name: string;
  available: boolean;
  version: string | null;
  location?: string;
  hint?: string;
  installable: boolean;
  installCmd?: string;
  isDefault: boolean;
}

export interface StartupPreflight {
  nodeVersion: string;
  nodeMajor: number;
  nodeOk: boolean;
  platform: string;
  arch: string;
  agents: AgentRuntime[];
  backends: StartupBackendCheck[];
  anyBackendAvailable: boolean;
  defaultBackend: string;
}

const MIN_NODE_MAJOR = 20;

/** Collect read-only startup checks. Backend probes run independently and degrade to unavailable. */
export async function collectStartupPreflight(): Promise<StartupPreflight> {
  const nodeVersion = process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split('.')[0] ?? '', 10);
  let agents: AgentRuntime[] = [];
  try {
    agents = await detectAgents();
  } catch {
    // detectAgents isolates probes; this is a final guard against a broken registry.
  }

  const defaultBackend = pickDefaultBackend(agents);
  const availability = new Map(
    agents.flatMap((agent) => agent.backends.map((backend) => [backend.backendId, backend] as const)),
  );
  const backends = visibleCatalog().map((entry) => {
    const backend = availability.get(entry.id);
    return {
      id: entry.id,
      name: entry.displayName,
      available: backend?.available === true,
      version: backend?.version ?? null,
      location: backend?.location,
      hint: backend?.available ? backend.hint : backend?.reason ?? entry.dep.detectHint,
      installable: backend?.installable ?? false,
      installCmd: backend?.installCmd ?? entry.dep.installCmd,
      isDefault: entry.id === defaultBackend,
    };
  });

  return {
    nodeVersion,
    nodeMajor,
    nodeOk: Number.isFinite(nodeMajor) && nodeMajor >= MIN_NODE_MAJOR,
    platform: platform(),
    arch: arch(),
    agents,
    backends,
    anyBackendAvailable: backends.some((backend) => backend.available),
    defaultBackend,
  };
}

let cachedStartupPreflight: Promise<StartupPreflight> | undefined;
let startupPreflightPrinted = false;

/** Cache the initial startup scan so multi-bot onboarding doesn't respawn every backend per bot. */
export function getStartupPreflight(opts?: { force?: boolean }): Promise<StartupPreflight> {
  if (opts?.force) return collectStartupPreflight();
  cachedStartupPreflight ??= collectStartupPreflight();
  return cachedStartupPreflight;
}

/** Print the full summary once per process; `doctor` renders its own detailed table. */
export function printStartupPreflight(result: StartupPreflight): void {
  if (startupPreflightPrinted) return;
  startupPreflightPrinted = true;

  console.log('\n🩺 启动前环境检查');
  console.log(`  ${result.nodeOk ? '✅' : '❌'} Node.js ${result.nodeVersion}${result.nodeOk ? '' : '（需要 Node.js 20 或更高版本）'}`);
  console.log(`  ℹ️ 运行平台 ${result.platform}/${result.arch}`);

  for (const backend of result.backends) {
    if (backend.available) {
      const version = backend.version ? ` ${backend.version}` : '';
      const preferred = backend.isDefault ? '（自动选择）' : '';
      const location = backend.location ? ` · ${backend.location}` : '';
      const hint = backend.hint ? ` · ${backend.hint}` : '';
      console.log(`  ✅ ${backend.name}${version}${preferred}${location}${hint}`);
    } else {
      const install = backend.installCmd ? `；${backend.installCmd}` : '';
      console.log(`  ⚪ ${backend.name} 未就绪${backend.hint ? ` · ${backend.hint}` : ''}${install}`);
    }
  }

  if (!result.anyBackendAvailable) {
    console.warn('  ⚠️ 尚无可用 Agent；Bridge 仍可完成飞书接入，安装并登录任一后端后再发任务。');
  }
  if (!result.nodeOk) {
    console.error('  ✗ 当前 Node.js 版本不能启动 Bridge。请升级到 Node.js 20 或更高版本。');
  }
  console.log('');
}
