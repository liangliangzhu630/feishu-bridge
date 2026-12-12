import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMessage, parseText, validateAction } from '../src/personal-tasks/parse';
import { PersonalTasks, type Dependencies, type Runner } from '../src/personal-tasks/service';
import { TaskStore } from '../src/personal-tasks/store';
import { personalRunner } from '../src/personal-tasks/runner';
import { feishuSource } from '../src/personal-tasks/feishu';
import type { Fields, Message, Source, Target, TaskSource, Token } from '../src/personal-tasks/types';
import { Semaphore } from '../src/bot/watchdog';
import type { AgentEvent, AgentThread } from '../src/agent/types';

const example = '【任务单】\n项目号：25467-1\n平台：QC8950\n更新点：\n1.测试飞书消息过滤\n验收标准：以该种卡片的消息@我，会触发本地agent回复';
const fields: Fields = { project: '25467-1', platform: 'QC8950', updates: '1.测试飞书消息过滤', acceptance: '以该种卡片的消息@我，会触发本地agent回复' };
const owner = 'ou_owner', account = 'account1', base = 1710000000000;
const message = (id = 'om_1', overrides: Partial<Message> = {}): Message => ({
  message_id: id, chat_id: 'oc_source', msg_type: 'text', create_time: String(base + 1000),
  sender: { id: 'ou_someone', id_type: 'open_id', sender_type: 'user' },
  mentions: [{ id: owner, id_type: 'open_id', key: '@_user_1' }],
  body: { content: JSON.stringify({ text: '@_user_1\n' + example }) }, ...overrides,
});
const content = (text: string) => ({ content: JSON.stringify({ text }) });
const directMessage = (id: string, overrides: Partial<Message> = {}) => message(id, {
  chat_type: 'p2p', chat_id: 'oc_direct', mentions: [], body: content(example), ...overrides,
});
describe('personal task format', () => {
  it('parses the documented example and free-form multiline values', async () => {
    const doc = await readFile(join(process.cwd(), 'docs/design/feishu-task-to-local-agent-flow.md'), 'utf8');
    expect(doc.replace(/\r\n/g, '\n')).toContain(example);
    expect(parseMessage(message(), owner, [])).toEqual(fields);
    expect(parseText('【任务单】\n平台: A\n项目号: 099\n验收标准:\n一\n二\n更新点: 甲\n乙')).toEqual({
      project: '099', platform: 'A', updates: '甲\n乙', acceptance: '一\n二' });
  });
  it.each(['项目号', '平台', '更新点', '验收标准'])('requires %s once, with nonempty content', label => {
    const lines = ['项目号：25467-1','平台：QC8950','更新点：修复联动','验收标准：测试通过'];
    const entry = lines.find(l => l.startsWith(label))!;
    for (const replacement of [[], [label + '： '], [entry, entry]]) {
      expect(parseText(['【任务单】', ...lines.flatMap(l => l === entry ? replacement : [l])].join('\n'))).toBeUndefined();
    }
  });
  it('requires authenticated mention of the owner, a human sender, and the marker', () => {
    for (const m of [
      message('1', { mentions: [], body: content('@我的名字\n' + example) }),
      message('2', { mentions: [{ id: 'all' }, { id: 'ou_other' }] }),
      message('3', { sender: { id: 'cli_bot', sender_type: 'app' } }),
      message('4', { body: content(example.replace('【任务单】', '普通讨论')) }),
      message('5', { chat_type: 'p2p' }), message('6', { deleted: true }),
    ]) expect(parseMessage(m, owner, [])).toBeUndefined();
  });
  it('handles Feishu rich text and accepts only approved structured cards with all fields', () => {
    const post = { zh_cn: { title: '', content: [[{ tag: 'at', user_id: '@_user_1' }], ...example.split('\n').map(text => [{ tag: 'text', text }])] } };
    expect(parseMessage(message('p', { msg_type: 'post', body: { content: JSON.stringify(post) } }), owner, [])).toEqual(fields);
    const v = { 项目号: '25467-1', 平台: 'QC8950', 更新点: fields.updates, 验收标准: fields.acceptance };
    const card = (variables: object) => message('c', { msg_type: 'interactive', body: { content: JSON.stringify({ type: 'template', data: { template_id: 'tpl', template_variable: variables } }) } });
    expect(parseMessage(card(v), owner, [])).toBeUndefined();
    expect(parseMessage(card(v), owner, ['tpl'])).toEqual(fields);
    expect(parseMessage({ ...card(v), body: { content: JSON.stringify({ json_card: card(v).body!.content }) } }, owner, ['tpl'])).toEqual(fields);
    expect(parseMessage(card({ ...v, 验收标准: '' }), owner, ['tpl'])).toBeUndefined();
    expect(parseMessage({ ...card(v), sender: { id: 'cli_app', sender_type: 'app' } }, owner, ['tpl'])).toBeUndefined();
  });
});

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function fixture(injected?: Runner | ((cwd: string) => Runner)) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bridge-personal-test-')));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const store = new TaskStore(join(dir, 'bot-a'), join(dir, 'claims'), 'cli_a');
  const target: Target = { cwd: dir, backend: 'codex-appserver' };
  const msgs = new Map<string, Message>([['om_1', message()]]);
  let now = base + 30000;
  const token = { access: 'dummy-access', refresh: 'dummy-refresh', expires: base + 9999999 };
  let saved: Token | undefined = token;
  const source = {
    identity: vi.fn(async () => ({ owner, account })),
    device: vi.fn(async () => ({ url: 'https://accounts.feishu.cn/example', code: 'display', privateCode: 'private-device', interval: 2, expires: now + 50000 })),
    exchange: vi.fn(async (): Promise<Token | 'pending' | 'slow_down'> => token),
    refresh: vi.fn(async () => token),
    search: vi.fn(async (_a: string, _start: number, _end: number, _page?: string, _signal?: AbortSignal,
      source: TaskSource = 'group'): Promise<{ ids: string[]; next?: string }> => ({
      ids: [...msgs.values()].filter(m => (m.chat_type ?? 'group') === source).map(m => m.message_id),
    })),
    read: vi.fn(async (_a: string, ids: string[]) => ids.flatMap(id => msgs.get(id) ?? [])),
  } satisfies Source;
  const run = vi.fn<Runner['run']>(async () => ({ status: 'done', text: '验收通过' }));
  const selectTarget = vi.fn<Runner['selectTarget']>(async () => target);
  const notify = vi.fn<Dependencies['notify']>(async () => {});
  const runner = typeof injected === 'function' ? injected(dir) : injected ?? { acquire: async () => () => {}, selectTarget, run };
  const deps: Dependencies = { store, source, runner, owner: () => owner,
    tokens: { read: async () => saved, write: async t => { saved = t; } }, notify, now: () => now };
  const service = new PersonalTasks(deps);
  cleanup.push(() => service.stop());
  await store.edit(s => { s.auth = { owner, account, since: base }; s.cursor = base; });
  return { store, service, deps, source, run, selectTarget, notify, target, msgs, dir, tick(ms = 60000) { now += ms; }, token };
}
describe('personal task intake with a temporary local data directory', () => {
  it('runs a direct task from a peer without an @ and restricts the result to the owner', async () => {
    const f = await fixture();
    const since = base + 500;
    await f.store.edit(s => { s.directScan = { since, cursor: since }; });
    f.msgs.clear();
    const candidates = [
      // mget may omit the chat type. The P2P query establishes the source.
      directMessage('om_direct', { chat_type: undefined }),
      directMessage('self', { sender: { id: owner, id_type: 'open_id', sender_type: 'user' } }),
      directMessage('bot', { sender: { id: 'cli_bot', sender_type: 'app' } }),
      directMessage('plain', { body: content('稍后处理这个任务单') }),
      directMessage('incomplete', { body: content(example.split('验收标准')[0]!) }),
      directMessage('history', { create_time: String(since - 1) }),
      directMessage('recalled', { deleted: true }),
      directMessage('group', { chat_type: 'group' }),
    ];
    for (const m of candidates) f.msgs.set(m.message_id, m);
    f.source.search.mockImplementation(async (_a, _s, _e, _p, _sig, source) => ({
      ids: source === 'p2p' ? ['om_direct', ...f.msgs.keys()] : [],
    }));
    // A normal robot push cannot confer private-conversation provenance.
    f.service.observePush('om_direct');
    await f.service.scan(); await f.service.pump(); await f.service.flush();
    await f.service.scan(); await f.service.pump();
    const state = await f.store.read();
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0]).toMatchObject({ id: 'om_direct', source: 'p2p', sender: 'ou_someone', ...fields, status: 'done' });
    expect(state.directScan?.cursor).toBe(base + 30_000);
    expect(state.ignored).toEqual([]);
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.notify.mock.calls.length).toBeGreaterThan(0);
    expect(f.notify.mock.calls.every(([to]) => to === owner)).toBe(true);
  });

  it('keeps private and group query progress independent when private access is unavailable', async () => {
    const f = await fixture();
    await f.store.edit(s => { s.directScan = { since: base, cursor: base }; });
    const privateMessage = directMessage('om_private');
    f.msgs.set(privateMessage.message_id, privateMessage);
    let privateAllowed = false;
    f.source.search.mockImplementation(async (_a, _s, _e, _p, _sig, source) => {
      if (source !== 'p2p') return { ids: ['om_1'] };
      if (!privateAllowed) throw new Error('缺少私聊读取权限');
      return { ids: ['om_private'] };
    });
    await f.service.scan(); await f.service.pump();
    const state = await f.store.read();
    expect(state.cursor).toBe(base + 30000);
    expect(state.directScan).toMatchObject({ cursor: base, diagnostic: '缺少私聊读取权限' });
    expect(state.tasks.map(t => t.id)).toEqual(['om_1']);

    privateAllowed = true;
    f.tick(); await f.service.scan();
    f.msgs.set('om_private', { ...privateMessage, deleted: true });
    await f.service.pump();
    const after = await f.store.read();
    expect(after.tasks[1]).toMatchObject({ id: 'om_private', source: 'p2p', status: 'cancelled' });
    expect(after.directScan?.diagnostic).toBeUndefined();
    expect(f.run).toHaveBeenCalledOnce();
  });

  it('automatically runs tasks from two unbound groups with arbitrary project and platform values', async () => {
    const f = await fixture();
    f.msgs.set('om_2', message('om_2', {
      chat_id: 'oc_other_group', sender: { id: 'ou_stranger', id_type: 'open_id', sender_type: 'user' },
      body: content('@_user_1\n' + example.replace('25467-1', 'NEW-99').replace('QC8950', '某个新平台')),
    }));
    f.msgs.set('missing', message('missing', { body: content(example.split('验收标准')[0]!) }));
    f.msgs.set('all', message('all', { mentions: [{ id: 'all' }] }));
    f.msgs.set('history', message('history', { create_time: String(base - 1) }));
    f.source.search.mockImplementation(async (_a, _s, _e, token) => token ? { ids: [...f.msgs.keys()].slice(1) } : { ids: ['om_1'], next: 'p2' });
    await Promise.all([f.service.scan(), f.service.scan()]);
    expect(f.source.search).toHaveBeenCalledTimes(2);
    await f.service.scan(); await f.service.pump(); await f.service.flush();
    const { tasks, cursor, ignored } = await f.store.read();
    expect(tasks.map(t => [t.chat, t.sender, t.status])).toEqual([['oc_source','ou_someone','done'],['oc_other_group','ou_stranger','done']]);
    expect(ignored).toEqual([{ id: 'missing', account, owner, chat: 'oc_source', sender: 'ou_someone', created: base + 1000 }]);
    expect(cursor).toBe(base + 30000);
    expect(f.run).toHaveBeenCalledTimes(2);
    expect(f.run.mock.calls[0]![0]).toEqual(f.target);
    expect(f.run.mock.calls[1]![1]).toMatchObject({ project: 'NEW-99', platform: '某个新平台' });
    expect(f.notify.mock.calls.length).toBeGreaterThan(0);
    expect(f.notify.mock.calls.every(([recipient]) => recipient === owner)).toBe(true);
  });
  it('takes a real-time push before search indexing and deduplicates it against later search', async () => {
    const f = await fixture();
    f.service.observePush('om_1');
    f.service.observePush('om_1');
    await vi.waitFor(async () => expect((await f.store.read()).tasks[0]?.status).toBe('done'), { timeout: 5000 });
    expect(f.source.search).not.toHaveBeenCalled();
    await f.service.scan(); await f.service.pump(); await f.service.flush();
    expect((await f.store.read()).tasks).toHaveLength(1);
    expect(f.run).toHaveBeenCalledOnce();
  }, 10000);
  it('retains incomplete search windows, deduplicates retries and refuses unreadable queued work', async () => {
    const f = await fixture();
    f.source.search.mockResolvedValueOnce({ ids: ['om_1', 'unreadable'] });
    await expect(f.service.scan()).rejects.toThrow(/原文/);
    expect((await f.store.read()).cursor).toBe(base);
    await f.service.scan();
    f.source.read.mockRejectedValueOnce(new Error('用户授权已失效'));
    await f.service.pump();
    expect((await f.store.read()).tasks.map(t => t.status)).toEqual(['queued']);
    expect(f.run).not.toHaveBeenCalled();
    await f.service.pump(); await f.service.flush();
    expect(f.run).toHaveBeenCalledOnce();
    const fresh = new PersonalTasks(f.deps); cleanup.push(() => fresh.stop());
    f.tick(); await fresh.scan(); await fresh.pump();
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.source.search.mock.lastCall![1]).toBe(base);
  });
  it('advances the cursor to the whole-second boundary accepted by Feishu', async () => {
    const f = await fixture();
    const since = base + 30_410;
    await f.store.edit(s => { s.auth!.since = since; s.cursor = since; });
    f.tick(620);
    await f.service.scan();
    expect(f.source.search).not.toHaveBeenCalled();
    expect((await f.store.read()).cursor).toBe(since);
    f.tick(1000);
    await f.service.scan();
    expect(f.source.search.mock.lastCall?.slice(1, 3)).toEqual([since, base + 31_000]);
    expect((await f.store.read()).cursor).toBe(base + 31_000);
  });
  it.each(['edit','recalled'] as const)('rechecks %s after waiting for the shared Agent slot', async change => {
    let grant!: (release: () => void) => void;
    const run = vi.fn<Runner['run']>();
    const f = await fixture(cwd => ({
      acquire: async () => new Promise(r => { grant = r; }),
      selectTarget: async () => ({ cwd, backend: 'codex-appserver' }),
      run,
    }));
    await f.service.scan(); const working = f.service.pump();
    await vi.waitFor(() => expect(grant).toBeTypeOf('function'));
    f.msgs.set('om_1', message('om_1', change === 'recalled' ? { deleted: true } : { body: content(example + '已编辑') }));
    grant(() => {}); await working;
    expect((await f.store.read()).tasks[0]!.status).toBe('cancelled'); expect(run).not.toHaveBeenCalled();
  });
  it('retains queued work when no Agent is available and resumes when one becomes ready', async () => {
    const f = await fixture();
    f.selectTarget.mockRejectedValueOnce(new Error('本机尚无可用 Agent'));
    await f.service.scan();
    await f.service.pump();
    expect((await f.store.read()).tasks[0]!.status).toBe('queued');
    expect(f.run).not.toHaveBeenCalled();
    await f.service.action({ kind: 'scan' });
    await vi.waitFor(async () => expect((await f.store.read()).tasks[0]!.status).toBe('done'), { timeout: 5000 });
    expect(f.run).toHaveBeenCalledOnce();
  }, 10000);
  it('recovers an interrupted run without repeating side effects and retries a private receipt with the same UUID', async () => {
    const f = await fixture();
    await f.service.scan();
    await f.store.edit(s => { s.tasks[0]!.status = 'running'; s.tasks[0]!.reports = []; });
    f.notify.mockRejectedValueOnce(new Error('私聊暂不可达'));
    await f.service.start();
    await vi.waitFor(async () => expect((await f.store.read()).tasks[0]!.status).toBe('aborted'));
    await f.service.flush(); await f.service.flush();
    await vi.waitFor(async () => expect((await f.store.read()).tasks[0]!.reports).toEqual([]));
    expect(f.notify.mock.calls[0]![2]).toBe(f.notify.mock.calls[1]![2]); expect(f.run).not.toHaveBeenCalled();
  });
  it('uses an atomic, account-scoped claim across bot workers', async () => {
    const f = await fixture();
    const other = new TaskStore(join(f.dir, 'bot-b'), f.store.ledger, 'cli_b');
    const won = await Promise.all([f.store.claim(account, 'om_a'), other.claim(account, 'om_a')]);
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(await other.claim('different-owner', 'om_a')).toBe(true);
  });
  it('authorizes without Agent setup, checks the owner and keeps device secrets out of the management file', async () => {
    const f = await fixture();
    await f.service.action({ kind: 'disconnect' });
    f.source.identity.mockResolvedValueOnce({ owner: 'ou_wrong', account: 'other' });
    await f.service.action({ kind: 'authorize' });
    await vi.waitFor(async () => expect((await f.store.read()).diagnostic ?? '').toContain('不是'), { timeout: 8000 });
    expect(await f.deps.tokens.read()).toBeUndefined();
    f.source.exchange.mockResolvedValueOnce('pending');
    await f.service.action({ kind: 'authorize' });
    await vi.waitFor(async () => {
      const s = await f.store.read();
      expect(s.auth?.owner, s.diagnostic).toBe(owner);
    }, { timeout: 8000 });
    const persisted = JSON.stringify(await f.store.read());
    for (const secret of ['dummy-access', 'dummy-refresh', 'private-device']) expect(persisted).not.toContain(secret);
    expect((await f.store.read()).cursor).toBe(base + 30000);
    expect((await f.store.read()).directScan).toMatchObject({ since: base + 30000, cursor: base + 30000 });
    expect(validateAction({ kind: 'authorize' })).toEqual({ kind: 'authorize' });
  }, 20000);
  it('remains entirely local and silent before opt-in', async () => {
    const f = await fixture();
    await f.service.action({ kind: 'disconnect' });
    f.service.observePush('om_1');
    await f.service.start(); await f.service.scan(); await f.service.pump(); await f.service.flush();
    expect(f.source.search).not.toHaveBeenCalled(); expect(f.source.read).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  });
});

describe('Feishu wire contract and existing Agent adapter', () => {
  it('uses user OAuth and raw cross-group search/mget requests', async () => {
    const http = vi.fn<typeof fetch>(async (input, init) => {
      const u = new URL(String(input));
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (u.pathname.endsWith('device_authorization')) {
        expect(u.host).toBe('accounts.feishu.cn'); expect(String(init?.body)).toContain('offline_access');
        expect(new URLSearchParams(String(init?.body)).get('scope')?.split(' ')).toContain('im:message.p2p_msg:get_as_user');
        return json({ verification_uri: 'https://accounts.feishu.cn/test', user_code: 'public', device_code: 'private' });
      }
      if (u.pathname === '/oauth/v3/token') return json({ access_token: 'u', refresh_token: 'r', expires_in: 3600 });
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer u');
      if (u.pathname.endsWith('user_info')) return json({ code: 0, data: { open_id: owner, union_id: 'un', tenant_key: 'tenant' } });
      if (u.pathname.endsWith('/search')) {
        expect(u.searchParams.get('page_token')).toBe('page');
        const body = JSON.parse(String(init?.body));
        const time_range = { start_time: '1970-01-01T00:00:00+00:00', end_time: '1970-01-01T00:00:01+00:00' };
        if (body.query === '任务单') {
          expect(body.filter).toEqual({ from_types: ['user'], chat_type: 'p2p', time_range });
          return json({ code: 0, data: { items: [{ meta_data: { message_id: 'om_direct' } }], has_more: false } });
        }
        expect(body).toEqual({ query: '', filter: { is_at_me: true, from_types: ['user'], chat_type: 'group', time_range } });
        return json({ code: 0, data: { items: [{ meta_data: { message_id: 'om_2' } }], has_more: true, page_token: 'next' } });
      }
      expect(u.pathname).toBe('/open-apis/im/v1/messages/mget');
      expect(u.searchParams.getAll('message_ids')).toEqual(['om_1', 'om_2']);
      expect(u.searchParams.get('card_msg_content_type')).toBe('raw_card_content');
      return json({ code: 0, data: { items: [message()] } });
    });
    const src = feishuSource('cli_test', 'mock_secret', 'feishu', http);
    expect((await src.device()).privateCode).toBe('private');
    expect(await src.exchange('private')).toMatchObject({ access: 'u' });
    expect((await src.identity('u')).owner).toBe(owner);
    expect(await src.search('u', 410, 1620, 'page')).toEqual({ ids: ['om_2'], next: 'next' });
    expect(await src.search('u', 410, 1620, 'page', undefined, 'p2p')).toEqual({ ids: ['om_direct'] });
    expect(await src.read('u', ['om_1','om_2'])).toEqual([message()]);
  });
  it('reports rejected parameter names without including echoed request values', async () => {
    const http = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      code: 99992402,
      error: { field_violations: [
        { field: 'filter.time_range.start_time', value: 'private-value' },
        { field: 'filter.time_range.end_time', value: 'private-value' },
      ] },
    }), { status: 400 }));
    const src = feishuSource('cli_test', 'mock_secret', 'feishu', http);
    await expect(src.search('u', 0, 1000)).rejects.toThrow(
      /^飞书接口 \/open-apis\/im\/v1\/messages\/search 返回 HTTP 400 99992402，请求参数校验失败（filter\.time_range\.start_time、filter\.time_range\.end_time）$/,
    );
  });
  const preference = ['codex-appserver', 'claude-agent', 'dsh-acp'];
  it.each(preference)('selects %s when it is the first installed Agent and runs with full access', async id => {
    const calls: string[] = [], close = vi.fn(async () => {});
    const thread = { runStreamed: (input: { text: string }) => {
      calls.push(input.text);
      return { events: (async function* (): AsyncGenerator<AgentEvent> { yield { type: 'text', itemId: '1', text: '验收通过' }; yield { type: 'done', turnId: '1' }; })(), turnId: () => '1' };
    }, close } as unknown as AgentThread;
    const selected = preference.indexOf(id);
    const probes: string[] = [];
    const backends = new Map(preference.map((candidate, index) => [candidate, {
      id: candidate,
      async isAvailable() {
        probes.push(candidate);
        // A failed version probe also permits trying the next backend.
        if (index < selected && candidate === 'codex-appserver') throw new Error('Codex probe failed');
        return index >= selected;
      },
      startThread: vi.fn(async () => thread),
    }]));
    const f = await fixture(cwd => personalRunner(new Semaphore(1), candidate => backends.get(candidate)!, () => 1000, cwd));
    await f.service.scan(); await f.service.pump(); await f.service.flush();
    expect(probes).toEqual(preference.slice(0, selected + 1));
    for (const [candidate, backend] of backends) {
      if (candidate === id) {
        expect(backend.startThread).toHaveBeenCalledOnce();
        expect(backend.startThread).toHaveBeenCalledWith({ cwd: f.dir, mode: 'full', network: true });
      } else {
        expect(backend.startThread).not.toHaveBeenCalled();
      }
    }
    expect(calls[0]).toContain('先用本机工具定位并读取');
    expect(calls[0]).toContain('按更新点要求的格式和篇幅直接交付结果');
    expect(calls[0]).toContain('仅在任务明确要求时在正文汇报验收结论');
    expect(calls[0]).toContain(fields.acceptance);
    expect(close).toHaveBeenCalledOnce();
    expect((await f.store.read()).tasks[0]).toMatchObject({ status: 'done', result: '验收通过', backend: id });
    expect(f.notify.mock.calls.every(([to]) => to === owner)).toBe(true);
  });
  it('uses the default Agent of each authorized bot when other Agents are also available', async () => {
    const backendFor = vi.fn((id: string) => ({ id, isAvailable: async () => true, startThread: vi.fn() }));
    const signal = new AbortController().signal;
    const cwd = await realpath(tmpdir());
    const claudeBot = personalRunner(new Semaphore(1), backendFor, () => 1000, cwd, () => 'claude-agent');
    const harnessBot = personalRunner(new Semaphore(1), backendFor, () => 1000, cwd, () => 'dsh-acp');
    expect(await claudeBot.selectTarget(signal)).toEqual({ cwd, backend: 'claude-agent' });
    expect(await harnessBot.selectTarget(signal)).toEqual({ cwd, backend: 'dsh-acp' });
    expect(backendFor.mock.calls).toEqual([['claude-agent'], ['dsh-acp']]);
  });
  it('uses the normal Agent order when a bot still names a retired backend', async () => {
    const backendFor = vi.fn((id: string) => ({ id, isAvailable: async () => id === 'dsh-acp', startThread: vi.fn() }));
    const cwd = await realpath(tmpdir());
    const runner = personalRunner(new Semaphore(1), backendFor, () => 1000, cwd, () => 'cursor-acp');
    expect(await runner.selectTarget(new AbortController().signal)).toEqual({ cwd, backend: 'dsh-acp' });
    expect(backendFor.mock.calls).toEqual([['codex-appserver'], ['claude-agent'], ['dsh-acp']]);
  });
  it('keeps a task queued when its bot’s default Agent is unavailable', async () => {
    const backendFor = vi.fn((id: string) => ({ id, isAvailable: async () => id === 'codex-appserver', startThread: vi.fn() }));
    const f = await fixture(cwd => personalRunner(new Semaphore(1), backendFor, () => 1000, cwd, () => 'claude-agent'));
    await f.service.scan();
    await f.service.pump();
    const state = await f.store.read();
    expect(state.tasks[0]?.status).toBe('queued');
    expect(state.diagnostic).toContain('默认 Agent「Claude」不可用');
    expect(backendFor.mock.calls).toEqual([['claude-agent']]);
  });
});
