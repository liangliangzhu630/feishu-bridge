import { createHash } from 'node:crypto';
import type { Message, Source, Token } from './types';

export const USER_SCOPES = 'search:message im:message:readonly im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user offline_access';
type Json = Record<string, unknown>;
function json(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
}
const required = (s: unknown): string => {
  if (typeof s !== 'string' || !s) throw new Error('飞书返回的数据不完整');
  return s;
};

// The message search endpoint rejects fractional seconds and accepts an
// explicit numeric offset, e.g. 2026-12-11T01:42:40+00:00.
function searchTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function invalidFields(error: unknown): string[] {
  const violations = json(error).field_violations;
  if (!Array.isArray(violations)) return [];
  return violations.map(v => json(v).field)
    .filter((field): field is string => typeof field === 'string' && /^[a-zA-Z_][a-zA-Z0-9_.]{0,79}$/.test(field))
    .slice(0, 4);
}

export function feishuSource(app: string, secret: string, tenant: string, http = fetch): Source {
  const domain = tenant === 'lark' ? 'larksuite.com' : 'feishu.cn';
  const accounts = 'https://accounts.' + domain, open = 'https://open.' + domain;
  async function request(url: string, init: RequestInit, signal?: AbortSignal, polling = false): Promise<Json> {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error('飞书请求超时')), 12_000);
    timeout.unref();
    try {
      const res = await http(url, { ...init, redirect: 'error', signal: controller.signal });
      const j = json(await res.json().catch(() => undefined));
      controller.signal.throwIfAborted();
      if (polling && (j.error === 'authorization_pending' || j.error === 'slow_down')) return j;
      if (!res.ok || j.error || (j.code !== undefined && j.code !== 0)) {
        // Do not expose response bodies, which may echo credentials or personal message content.
        const code = Number.isSafeInteger(j.code) ? j.code : String(j.error ?? '').replace(/[^a-z_]/g, '').slice(0, 40);
        const endpoint = `飞书接口 ${new URL(url).pathname} 返回 HTTP ${res.status} ${code}`;
        if (code === 99992402) {
          const fields = invalidFields(j.error);
          throw new Error(`${endpoint}，请求参数校验失败${fields.length ? '（' + fields.join('、') + '）' : ''}`);
        }
        throw new Error(`${endpoint}，请检查网络、用户权限或重新授权`);
      }
      return j;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }
  const form = (params: Record<string, string>, headers?: Record<string, string>): RequestInit =>
    ({ method: 'POST', headers, body: new URLSearchParams(params) });
  async function token(params: Record<string, string>, signal?: AbortSignal, poll = false) {
    return request(accounts + '/oauth/v3/token', form({ client_id: app, client_secret: secret, ...params }), signal, poll);
  }
  function unpack(r: Json): Token {
    if (!r.refresh_token) throw new Error('未获得刷新凭证，请开通并授权 offline_access');
    if (!(Number(r.expires_in) > 0)) throw new Error('飞书未返回凭证有效期');
    return { access: required(r.access_token), refresh: required(r.refresh_token), expires: Date.now() + Number(r.expires_in) * 1000 };
  }
  async function api(path: string, access: string, signal?: AbortSignal, body?: object): Promise<Json> {
    const r = await request(open + '/open-apis/' + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + access, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    }, signal);
    if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data)) throw new Error('飞书未返回请求数据');
    return json(r.data);
  }
  return {
    async device(signal) {
      const j = await request(accounts + '/oauth/v1/device_authorization', form({ client_id: app, scope: USER_SCOPES },
        { Authorization: 'Basic ' + Buffer.from(app + ':' + secret).toString('base64') }), signal);
      const url = new URL(required(j.verification_uri_complete || j.verification_uri));
      if (url.protocol !== 'https:' || !['feishu.cn', 'larksuite.com', 'larkoffice.com', 'feishu.net'].some(d => url.hostname === d || url.hostname.endsWith('.' + d)))
        throw new Error('飞书未返回可信的授权地址');
      return { url: url.href, code: required(j.user_code), privateCode: required(j.device_code),
        expires: Date.now() + (Number(j.expires_in) || 240) * 1000, interval: Math.max(1, Number(j.interval) || 5) * 1000 };
    },
    async exchange(deviceCode, signal) {
      const j = await token({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode }, signal, true);
      if (j.error === 'authorization_pending') return 'pending';
      if (j.error === 'slow_down') return 'slow_down';
      return unpack(j);
    },
    async refresh(t, signal) {
      return unpack(await token({ grant_type: 'refresh_token', refresh_token: t.refresh }, signal));
    },
    async identity(access, signal) {
      const j = await api('authen/v1/user_info', access, signal);
      return { owner: required(j.open_id),
        account: createHash('sha256').update([domain, required(j.tenant_key), required(j.union_id)].join('/')).digest('hex') };
    },
    async search(access, start, end, page, signal, source = 'group') {
      const q = new URLSearchParams({ page_size: '50' });
      if (page) q.set('page_token', page);
      const j = await api('im/v1/messages/search?' + q, access, signal, {
        query: source === 'p2p' ? '任务单' : '',
        filter: {
          ...(source === 'group' && { is_at_me: true }),
          chat_type: source,
          from_types: ['user'],
          time_range: { start_time: searchTimestamp(start), end_time: searchTimestamp(end) },
        },
      });
      const items = j.items ?? [];
      if (!Array.isArray(items) || typeof j.has_more !== 'boolean') throw new Error('飞书搜索分页数据不完整');
      return {
        ids: items.map(item => required(json(json(item).meta_data).message_id)),
        next: j.has_more ? required(j.page_token) : undefined,
      };
    },
    async read(access, ids, signal) {
      const q = new URLSearchParams({ card_msg_content_type: 'raw_card_content' });
      for (const id of ids) q.append('message_ids', id);
      const j = await api('im/v1/messages/mget?' + q, access, signal);
      if (!Array.isArray(j.items)) throw new Error('未能读取候选消息原文');
      return j.items as Message[];
    },
  };
}
