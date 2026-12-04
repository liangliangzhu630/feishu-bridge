import { expect, it } from 'vitest';
import { inspectPermissionList } from '../src/config/permission-list';
import { REQUIRED_SCOPES } from '../src/config/scopes';

it('counts scopes by identity and never treats user scopes as tenant grants', () => {
  const granted = REQUIRED_SCOPES[0];
  expect(inspectPermissionList({ scopes: { tenant: [granted, granted], user: REQUIRED_SCOPES } })).toEqual({
    state: 'loaded',
    tenantCount: 1,
    userCount: REQUIRED_SCOPES.length,
    missingTenantScopes: REQUIRED_SCOPES.slice(1),
  });
});

it('rejects malformed lists and private-chat policies as a scope export', () => {
  expect(inspectPermissionList({ scopes: { tenant: [42], user: [] } })).toEqual({ state: 'invalid' });
  expect(inspectPermissionList({ version: 1, bots: {} })).toEqual({ state: 'invalid' });
});
