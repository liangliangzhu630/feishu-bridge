import type { BackendProbe, PermissionMode } from './types';
import { DEFAULT_BACKEND_ID } from './types';
import {
  catalogById,
  isInstallable,
  visibleCatalog,
  type AgentFamily,
  type BackendCatalogEntry,
} from './catalog';
import { createBackend } from './backend-registry';

/** Agent 家族按 catalog 登记；新 Agent 加入 catalog 后会自动进入发现结果。 */
export type AgentId = AgentFamily;

/** 单个后端在当前机器上的发现结果。 */
export interface BackendAvailability {
  backendId: string;
  available: boolean;
  /** 不可用原因或登录提示。 */
  reason?: string;
  /** 后端探测器提供的补充提示，包括可用时的认证说明。 */
  hint?: string;
  version: string | null;
  location?: string;
  depState?: BackendProbe['depState'];
  supportedModes?: readonly PermissionMode[];
  installable: boolean;
  installCmd?: string;
}

/** 一个 Agent 家族及其在本机可用的接入后端。 */
export interface AgentRuntime {
  id: AgentId;
  displayName: string;
  installed: boolean;
  version: string | null;
  backends: BackendAvailability[];
  installHint?: string;
}

async function probeBackend(entry: BackendCatalogEntry): Promise<BackendAvailability> {
  let probe: BackendProbe | undefined;
  try {
    probe = await createBackend(entry.id).doctor({ force: true });
  } catch (err) {
    probe = {
      ok: false,
      version: null,
      hint: err instanceof Error ? err.message : String(err),
    };
  }

  const available = probe?.ok === true;
  return {
    backendId: entry.id,
    available,
    reason: available ? undefined : probe?.hint ?? entry.dep.detectHint,
    hint: probe?.hint,
    version: probe?.version ?? null,
    location: probe?.location,
    depState: probe?.depState,
    supportedModes: entry.supportedModes,
    installable: !available && (probe?.installable ?? isInstallable(entry)),
    installCmd: entry.dep.installCmd,
  };
}

/** 探测 catalog 中全部可见后端，按 Agent 家族分组。每个失败只影响自身。 */
export async function detectAgents(): Promise<AgentRuntime[]> {
  const entries = visibleCatalog();
  const availability = await Promise.all(entries.map(probeBackend));
  const groups = new Map<string, AgentRuntime>();

  entries.forEach((entry, index) => {
    const backend = availability[index]!;
    let agent = groups.get(entry.agentFamily);
    if (!agent) {
      agent = {
        id: entry.agentFamily,
        displayName: entry.displayName,
        installed: false,
        version: null,
        backends: [],
      };
      groups.set(entry.agentFamily, agent);
    }
    agent.backends.push(backend);
    if (backend.available) {
      agent.installed = true;
      agent.version ??= backend.version;
    }
    if (!agent.installHint && !backend.available) {
      agent.installHint = backend.reason ?? entry.dep.detectHint;
    }
  });

  return [...groups.values()];
}

/** 选择本机已就绪且 catalog 允许自动选择的最高优先级后端。 */
export function pickDefaultBackend(agents: AgentRuntime[]): string {
  const available = new Set(
    agents.flatMap((agent) => agent.backends.filter((backend) => backend.available).map((backend) => backend.backendId)),
  );
  const candidate = visibleCatalog()
    .filter((entry) => available.has(entry.id) && entry.autoSelectPriority !== undefined)
    .sort((a, b) => b.autoSelectPriority! - a.autoSelectPriority!)[0];
  return candidate?.id ?? DEFAULT_BACKEND_ID;
}

/**
 * 有效默认后端：按本机探测结果选择。显式项目设置仍优先于该默认值。
 * daemon 生命周期内缓存结果；体检和刚安装依赖后的调用可用 force 重新探测。
 */
let defaultCache: string | undefined;
export async function effectiveDefaultBackend(opts?: { force?: boolean }): Promise<string> {
  if (!opts?.force && defaultCache !== undefined) return defaultCache;
  try {
    defaultCache = pickDefaultBackend(await detectAgents());
  } catch {
    defaultCache = DEFAULT_BACKEND_ID;
  }
  return defaultCache;
}

/** 显式项目后端有效时沿用；未设置或已移除时继承本机自动选择结果。 */
export async function backendForProject(
  project: { backend?: string },
  opts?: { force?: boolean },
): Promise<string> {
  if (project.backend && catalogById(project.backend)) return project.backend;
  return effectiveDefaultBackend(opts);
}

/** 一个 Agent 家族下的全部后端可用性。 */
export function familyOf(agents: AgentRuntime[], family: AgentFamily): AgentRuntime | undefined {
  return agents.find((agent) => agent.id === family);
}

/** 将发现结果转换成通用后端体检结果。 */
export function availabilityToProbe(backend: BackendAvailability): BackendProbe {
  return {
    ok: backend.available,
    version: backend.version,
    location: backend.location,
    hint: backend.available ? backend.hint : backend.reason,
    installable: backend.installable || undefined,
    depState: backend.depState ?? (backend.available ? 'installed' : backend.installable ? 'not-installed' : 'external-missing'),
  };
}
