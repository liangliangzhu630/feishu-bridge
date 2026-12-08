export { backendIds, createBackend } from './backend-registry';
export { DEFAULT_BACKEND_ID } from './types';

export type * from './types';
export {
  BACKEND_CATALOG,
  visibleCatalog,
  catalogById,
  catalogByFamily,
  catalogBackendIds,
  isInstallable,
} from './catalog';
export type { AgentFamily, BackendAccess, DepKind, BackendDep, BackendCatalogEntry } from './catalog';
export {
  detectAgents,
  effectiveDefaultBackend,
  backendForProject,
  type AgentId,
  type AgentRuntime,
  type BackendAvailability,
} from './detect';
export {
  loadBackendDep,
  isBackendDepInstalled,
  isBackendBinInstalled,
  isBackendEntryInstalled,
  isBackendInstalledInUserDir,
  installedBackendVersion,
  backendsBinPath,
  BackendNotInstalledError,
} from './backend-loader';
export {
  installBackendDep,
  uninstallBackendDep,
  latestNpmVersion,
  ensureBackendsDir,
  buildInstallCommand,
  stripVersion,
  type InstallResult,
  type InstallProgress,
} from './installer';
