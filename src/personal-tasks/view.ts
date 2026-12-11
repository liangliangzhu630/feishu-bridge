import { catalogById } from '../agent/catalog';
import { USER_SCOPES } from './feishu';
import { PERSONAL_TASK_BACKENDS, type PersonalView, type State } from './types';
export type { PersonalView } from './types';

export function personalView(s: State, owner: string | undefined, app: string, tenant: string, defaultBackend?: string): PersonalView {
  const available = s.tasks.filter(t => t.owner === owner);
  const active = (status: State['tasks'][number]['status']) => status === 'queued' || status === 'running';
  const tasks = available.filter(t => active(t.status))
    .concat(available.filter(t => !active(t.status)).slice(-100))
    .sort((a, b) => b.created - a.created)
    .map(({ id, project, platform, updates, acceptance, status, backend, chat, sender, result, created, source }) => ({
      id, project, platform, updates, acceptance, status, backend, chat, sender, result, created, source,
      backendName: backend ? catalogById(backend)?.displayName ?? backend : undefined,
    }));
  const ignored = s.ignored.filter(t => t.owner === owner)
    .sort((a, b) => b.created - a.created)
    .map(({ id, chat, sender, created }) => ({ id, chat, sender, created }));
  const url = new URL('/app/' + encodeURIComponent(app) + '/auth', tenant === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn');
  url.searchParams.set('q', USER_SCOPES.split(' ').join(','));
  url.searchParams.set('token_type', 'user');
  const preferred = typeof defaultBackend === 'string' ? defaultBackend.trim() : '';
  const directScan = s.directScan && { lastScan: s.directScan.lastScan, diagnostic: s.directScan.diagnostic };
  return { authorized: !!s.auth && s.auth.owner === owner, ownerRegistered: !!owner, device: s.device, cursor: s.cursor,
    lastScan: s.lastScan, diagnostic: s.diagnostic, directScan, deliveryError: s.deliveryError, templates: s.templates, tasks, ignored,
    scopes: USER_SCOPES.split(' '), permissionsUrl: url.href, backendOrder: PERSONAL_TASK_BACKENDS,
    defaultAgentName: preferred ? catalogById(preferred)?.displayName ?? preferred : undefined };
}
