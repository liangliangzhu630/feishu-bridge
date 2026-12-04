import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './paths';
import { REQUIRED_SCOPES } from './scopes';

export interface PermissionListReport {
  state: 'loaded' | 'invalid';
  tenantCount?: number;
  userCount?: number;
  missingTenantScopes?: string[];
}

export function inspectPermissionList(input: unknown): PermissionListReport {
  const scopes = (input as { scopes?: Record<string, unknown> } | null)?.scopes;
  const tenant = scopes?.tenant;
  const user = scopes?.user;
  if (!Array.isArray(tenant) || !Array.isArray(user) ||
      ![...tenant, ...user].every(scope => typeof scope === 'string' && /^[a-z0-9:_.-]+$/i.test(scope))) {
    return { state: 'invalid' };
  }
  const tenantScopes = new Set<string>(tenant);
  return {
    state: 'loaded',
    tenantCount: tenantScopes.size,
    userCount: new Set(user).size,
    missingTenantScopes: REQUIRED_SCOPES.filter(scope => !tenantScopes.has(scope)),
  };
}

export async function readPermissionList(
  file = process.env.FEISHU_PERMISSION_LIST || join(paths.appDir, 'permission_list.json'),
): Promise<PermissionListReport | undefined> {
  try {
    const raw = await readFile(file, 'utf8');
    return inspectPermissionList(JSON.parse(raw.replace(/^\uFEFF/, '')));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : { state: 'invalid' };
  }
}
