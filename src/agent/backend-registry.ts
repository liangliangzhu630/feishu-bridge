import { HarnessBackend } from './harness';
import type { AgentBackend } from './types';
import { DEFAULT_BACKEND_ID } from './types';
import { catalogBackendIds } from './catalog';
import { CodexAppServerBackend } from './codex-appserver/backend';
import { ClaudeAgentBackend } from './claude-agent/backend';
import { CursorAcpBackend } from './cursor-acp/backend';

/** Runtime factories stay separate from catalog metadata and are imported by detection. */
const REGISTRY = new Map<string, () => AgentBackend>([
  ['codex-appserver', () => new CodexAppServerBackend()],
  ['dsh-acp', () => new HarnessBackend()],
  ['claude-agent', () => new ClaudeAgentBackend()],
  ['cursor-acp', () => new CursorAcpBackend()],
]);

/** Registered backend ids, derived from the catalog (the catalog is authoritative). */
export function backendIds(): string[] {
  return catalogBackendIds();
}

/** Construct a backend lazily. No id uses the Codex compatibility default. */
export function createBackend(id: string = DEFAULT_BACKEND_ID): AgentBackend {
  const make = REGISTRY.get(id);
  if (!make) {
    throw new Error(`未知 agent 后端「${id}」（可用：${backendIds().join('、')}）`);
  }
  return make();
}
