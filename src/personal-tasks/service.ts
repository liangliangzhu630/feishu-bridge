import { randomUUID } from 'node:crypto';
import { matchesTaskSource, parseMessage, validateAction } from './parse';
import { TaskStore } from './store';
import type { Action, Fields, Identity, MentionRecord, Source, State, Status, Target, Task, TaskSource, Token } from './types';

const MINUTE = 60_000;
const POLL_MS = 15_000;
const MESSAGE_BATCH_SIZE = 50;
const PUSH_BUFFER_SIZE = 500;
const IGNORED_LIMIT = 200;
const labels: Record<Status, string> = {
  queued: '已排队', running: '开始执行', done: '已完成', failed: '失败', aborted: '已中止', cancelled: '已取消',
};

const explain = (err: unknown) => (err instanceof Error ? err.message : '个人任务处理失败').slice(0, 300);
const isActive = (s: Status) => s === 'queued' || s === 'running';

function transition(task: Task, status: Status, result?: string) {
  task.status = status;
  task.result = result?.slice(0, 8000);
  task.reports.push({
    id: randomUUID(),
    text: `个人任务 · ${task.project} / ${task.platform} · ${labels[status]}\n${(task.result || task.updates).slice(0, 3500)}`,
  });
}

function serial() {
  let tail = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.then(() => {}, () => {});
    return run;
  };
}

export interface Runner {
  acquire(signal: AbortSignal): Promise<(() => void) | null>;
  selectTarget(signal: AbortSignal): Promise<Target>;
  run(target: Target, task: Fields, signal: AbortSignal, progress: () => Promise<void>): Promise<{
    status: 'done' | 'failed' | 'aborted';
    text: string;
  }>;
}

export interface Dependencies {
  store: TaskStore;
  source: Source;
  owner(): string | undefined;
  tokens: { read(): Promise<Token | undefined>; write(token?: Token): Promise<void> };
  runner: Runner;
  notify(owner: string, text: string, uuid: string): Promise<void>;
  now?: () => number;
}

export class PersonalTasks {
  private readonly creds = serial();
  private readonly admin = serial();
  private readonly pushIds = new Set<string>();
  private readonly lifetime = new AbortController();
  private readonly now: () => number;
  private access = new AbortController();
  private poll?: NodeJS.Timeout;
  private deviceTimer?: NodeJS.Timeout;
  private deviceGeneration = 0;
  private disconnecting = false;
  private scanWork?: Promise<void>;
  private pushWork?: Promise<void>;
  private worker?: Promise<void>;
  private delivery?: Promise<void>;
  private current?: AbortController;

  constructor(private readonly d: Dependencies) {
    this.now = d.now ?? Date.now;
  }

  private get store() { return this.d.store; }
  private get closed() { return this.lifetime.signal.aborted; }

  private valid(s: State, identity?: Identity): boolean {
    return !this.closed && !this.disconnecting && !!s.auth && s.auth.owner === this.d.owner() &&
      (!identity || (identity.owner === s.auth.owner && identity.account === s.auth.account));
  }

  private watch(p: Promise<unknown>) {
    void p.catch(() => {});
  }

  private diagnostic(err: unknown) {
    if (this.closed || this.disconnecting) return Promise.resolve();
    return this.store.edit(s => { s.diagnostic = explain(err); });
  }

  async start() {
    await this.store.edit(s => {
      if (s.device) {
        delete s.device;
        s.diagnostic = '授权未完成，请重新发起个人授权';
      }
      for (const task of s.tasks) {
        if (task.status === 'running') transition(task, 'aborted', 'Bridge 已重启，开始过的任务不会自动重跑。');
      }
    });
    this.schedule(0);
  }

  private schedule(delay: number) {
    clearTimeout(this.poll);
    if (this.closed) return;
    this.poll = setTimeout(() => this.watch(this.cycle()), delay);
    this.poll.unref();
  }

  private async cycle() {
    let delay = POLL_MS;
    try {
      const state = await this.store.read();
      if (this.valid(state)) {
        try { await this.scan(); } finally { this.watch(this.pump()); }
        const latest = await this.store.read();
        const direct = latest.directScan;
        const stalled = latest.cursor && this.now() - latest.cursor > MINUTE;
        const directBacklog = direct && !direct.diagnostic && this.now() - direct.cursor > MINUTE;
        if (stalled || directBacklog) delay = 1000;
      }
    } catch (error) {
      delay = MINUTE;
      await this.diagnostic(error);
    } finally {
      this.watch(this.flush());
      this.schedule(delay);
    }
  }

  private token(signal: AbortSignal) {
    return this.creds(async () => {
      signal.throwIfAborted();
      let token = await this.d.tokens.read();
      if (!token) throw new Error('个人授权凭证不存在，请重新授权');
      if (token.expires < this.now() + MINUTE) {
        token = await this.d.source.refresh(token, signal);
        await this.d.tokens.write(token);
      }
      signal.throwIfAborted();
      return token.access;
    });
  }

  private pollDevice(code: string, expires: number, interval: number, generation: number) {
    if (this.closed || generation !== this.deviceGeneration) return;
    this.deviceTimer = setTimeout(() => this.watch(this.completeDevice(code, expires, interval, generation)), interval);
    this.deviceTimer.unref();
  }

  private async completeDevice(code: string, expires: number, interval: number, generation: number) {
    const signal = this.lifetime.signal;
    try {
      if (this.now() >= expires) throw new Error('个人授权码已过期，请重新授权');
      const token = await this.d.source.exchange(code, signal);
      if (typeof token === 'string') {
        this.pollDevice(code, expires, interval + (token === 'slow_down' ? 5000 : 0), generation);
        return;
      }
      const identity = await this.d.source.identity(token.access, signal);
      await this.admin(async () => {
        if (this.closed || generation !== this.deviceGeneration) return;
        if (identity.owner !== this.d.owner()) throw new Error('授权账号不是此机器人的所有者');
        await this.creds(() => this.d.tokens.write(token));
        await this.store.edit(s => {
          const since = this.now();
          if (s.auth?.account !== identity.account) {
            s.cursor = since;
            s.auth = { ...identity, since };
            s.directScan = { since, cursor: since };
          } else {
            s.auth.owner = identity.owner;
            // An existing group authorization starts accepting private tasks
            // only from the authorization that requests the private scope.
            s.directScan ??= { since, cursor: since };
          }
          delete s.directScan.diagnostic;
          delete s.device;
          delete s.diagnostic;
        });
        this.schedule(0);
      });
    } catch (error) {
      if (generation === this.deviceGeneration && !this.closed) {
        await this.store.edit(s => {
          if (generation !== this.deviceGeneration) return;
          delete s.device;
          s.diagnostic = explain(error);
        });
      }
    }
  }

  action(input: Action) {
    return this.admin(async () => {
      if (this.closed) throw new Error('机器人已停止');
      const action = validateAction(input);
      switch (action.kind) {
        case 'authorize': {
          if (!this.d.owner()) throw new Error('请先在机器人单聊中登记所有者');
          const device = await this.d.source.device(this.lifetime.signal);
          this.lifetime.signal.throwIfAborted();
          clearTimeout(this.deviceTimer);
          const generation = ++this.deviceGeneration;
          await this.store.edit(s => {
            s.device = { url: device.url, code: device.code, expires: device.expires };
            delete s.diagnostic;
          });
          this.pollDevice(device.privateCode, device.expires, device.interval, generation);
          break;
        }
        case 'disconnect':
          await this.disconnect();
          break;
        case 'scan':
          if (!this.valid(await this.store.read())) throw new Error('请先完成所有者个人授权');
          this.schedule(0);
          break;
        case 'templates':
          await this.store.edit(s => { s.templates = action.ids; });
          break;
      }
    });
  }

  private async disconnect() {
    this.disconnecting = true;
    this.deviceGeneration++;
    clearTimeout(this.deviceTimer);
    this.access.abort();
    this.current?.abort();
    this.pushIds.clear();
    try {
      await this.store.edit(s => {
        delete s.auth;
        delete s.device;
        delete s.cursor;
        delete s.lastScan;
        delete s.diagnostic;
        delete s.directScan;
        for (const task of s.tasks) {
          if (isActive(task.status)) transition(task, task.status === 'running' ? 'aborted' : 'cancelled', '本机已解除个人授权');
        }
      });
      await this.creds(() => this.d.tokens.write(undefined));
      this.watch(this.flush());
    } finally {
      this.access = new AbortController();
      this.disconnecting = false;
    }
  }

  scan(): Promise<void> {
    return this.scanWork ??= this.scanOnce().finally(() => { this.scanWork = undefined; });
  }

  private async scanOnce() {
    const signal = this.access.signal;
    const state = await this.store.read();
    if (!this.valid(state) || signal.aborted) return;
    const auth = state.auth!;
    const direct = state.directScan;
    const [groupResult, directResult] = await Promise.allSettled([
      this.scanWindow(auth, 'group', auth.since, state.cursor ?? auth.since, signal),
      direct && this.scanWindow(auth, 'p2p', direct.since, direct.cursor, signal),
    ]);
    if (directResult.status === 'rejected' && !signal.aborted) {
      await this.store.edit(s => {
        if (!signal.aborted && this.valid(s, auth) && s.directScan?.since === direct?.since && s.directScan) {
          s.directScan.diagnostic = explain(directResult.reason);
        }
      });
    }
    if (groupResult.status === 'rejected') throw groupResult.reason;
  }

  private async scanWindow(auth: NonNullable<State['auth']>, source: TaskSource, since: number, cursor: number, signal: AbortSignal) {
    const start = Math.max(since, cursor - 5 * MINUTE);
    // Search accepts whole seconds. Only advance to the boundary actually
    // sent to Feishu, and wait for a full queryable interval after authorization.
    const end = Math.floor(Math.min(this.now(), cursor + 30 * MINUTE) / 1000) * 1000;
    if (end <= start) return;
    const token = await this.token(signal);
    const seen = new Set<string>();
    let page: string | undefined;
    let complete = true;
    do {
      if (signal.aborted || this.d.owner() !== auth.owner) return;
      const found = await this.d.source.search(token, start, end, page, signal, source);
      if (!(await this.readAndRecord(found.ids, auth, token, end, signal, source, since))) complete = false;
      page = found.next;
      if (page && seen.has(page)) throw new Error('飞书分页标记重复，保留本次查询区间');
      if (page) seen.add(page);
    } while (page);
    if (signal.aborted) return;
    if (!complete) throw new Error('部分候选消息原文、来源或提交人不可读，保留本次查询区间等待重试');
    await this.store.edit(current => {
      if (signal.aborted || !this.valid(current, auth)) return;
      if (source === 'p2p') {
        const direct = current.directScan;
        if (direct?.since !== since) return;
        direct.cursor = end;
        direct.lastScan = this.now();
        delete direct.diagnostic;
        return;
      }
      current.cursor = end;
      current.lastScan = this.now();
      delete current.diagnostic;
    });
  }

  /** The bot can get an earlier signal for groups it already receives. Use
   * the same user credential and deduplication as the cross-group scan. */
  observePush(id: string): void {
    if (this.closed || this.disconnecting || !id || this.pushIds.size >= PUSH_BUFFER_SIZE) return;
    this.pushIds.add(id);
    this.startPushRead();
  }

  private startPushRead() {
    if (this.pushWork || this.closed || !this.pushIds.size) return;
    const work = this.readPushes().finally(() => {
      this.pushWork = undefined;
      this.startPushRead();
    });
    this.pushWork = work;
    this.watch(work);
  }

  private async readPushes() {
    while (this.pushIds.size && !this.closed) {
      const signal = this.access.signal;
      const ids = [...this.pushIds].slice(0, MESSAGE_BATCH_SIZE);
      for (const id of ids) this.pushIds.delete(id);
      try {
        const state = await this.store.read();
        if (!this.valid(state) || signal.aborted) continue;
        const token = await this.token(signal);
        const complete = await this.readAndRecord(ids, state.auth!, token, this.now() + 30_000, signal);
        if (!complete && !signal.aborted) await this.diagnostic(new Error('部分实时消息不可读，将通过跨群查询重试'));
      } catch (error) {
        if (!signal.aborted) await this.diagnostic(error);
      } finally {
        this.watch(this.pump());
        this.watch(this.flush());
      }
    }
  }

  private async readAndRecord(ids: string[], auth: NonNullable<State['auth']>, token: string, end: number, signal: AbortSignal,
    source: TaskSource = 'group', since = auth.since) {
    const state = await this.store.read();
    if (!this.valid(state, auth) || signal.aborted) return false;
    const known = (s: State) => new Set([...s.tasks, ...s.ignored].filter(t => t.account === auth.account).map(t => t.id));
    const decided = known(state);
    const unread = [...new Set(ids)].filter(id => !decided.has(id));
    if (!unread.length) return true;
    const items = await this.d.source.read(token, unread, signal);
    const messages = new Map(items.map(m => [m.message_id, m]));
    return this.store.edit(async current => {
      if (!this.valid(current, auth) || signal.aborted) return false;
      if (source === 'p2p' && current.directScan?.since !== since) return false;
      const currentDecisions = known(current);
      let complete = true;
      for (const id of unread) {
        if (currentDecisions.has(id)) continue;
        const message = messages.get(id);
        if (message?.deleted) continue;
        const created = Number(message?.create_time);
        if (!message?.chat_id || !message.sender?.id || !message.sender.sender_type || !Number.isSafeInteger(created)) {
          complete = false;
          continue;
        }
        if (created < since || created > end || !matchesTaskSource(message, auth.owner, source)) continue;
        if (!message.body?.content) {
          complete = false;
          continue;
        }
        const ref: MentionRecord = {
          id, account: auth.account, owner: auth.owner, sender: message.sender.id, chat: message.chat_id, created,
        };
        const fields = parseMessage(message, auth.owner, current.templates, source);
        if (!fields) {
          if (source === 'group') current.ignored.push(ref);
        } else if (await this.store.claim(auth.account, id)) {
          const task: Task = { ...ref, ...fields, ...(source === 'p2p' && { source }), status: 'queued', reports: [] };
          transition(task, 'queued');
          current.tasks.push(task);
        }
      }
      if (current.ignored.length > IGNORED_LIMIT) current.ignored = current.ignored.slice(-IGNORED_LIMIT);
      return complete;
    });
  }

  pump(): Promise<void> {
    return this.worker ??= this.drain().catch(error => this.diagnostic(error)).finally(() => { this.worker = undefined; });
  }

  private async drain() {
    for (;;) {
      const state = await this.store.read();
      if (!this.valid(state)) return;
      const task = state.tasks.find(t => t.status === 'queued' && t.account === state.auth!.account && t.owner === state.auth!.owner);
      if (!task) return;
      await this.execute(task);
    }
  }

  private async execute(task: Task) {
    const controller = new AbortController();
    this.current = controller;
    const signal = controller.signal;
    const find = (s: State) => s.tasks.find(t => t.account === task.account && t.id === task.id);
    let release: (() => void) | null = null;
    try {
      release = await this.d.runner.acquire(signal);
      if (!release || signal.aborted || this.closed) return;
      // Read the original again after waiting for an Agent slot. A revoked
      // authorization or lost group access cannot execute a stale local copy.
      const token = await this.token(signal);
      const identity = await this.d.source.identity(token, signal);
      if (identity.owner !== task.owner || identity.account !== task.account) throw new Error('个人授权身份已变化，请重新授权');
      const raw = (await this.d.source.read(token, [task.id], signal)).find(m => m.message_id === task.id);
      if (!raw) throw new Error('执行前无法读取原消息，保留队列等待重试');
      const target = await this.d.runner.selectTarget(signal);
      const shouldRun = await this.store.edit(s => {
        const live = find(s);
        if (!live || live.status !== 'queued' || !this.valid(s, identity) || signal.aborted) return;
        const fields = parseMessage(raw, task.owner, s.templates, live.source);
        if (!fields || raw.sender?.id !== task.sender || raw.chat_id !== task.chat || (Object.keys(fields) as (keyof Fields)[]).some(k => fields[k] !== task[k])) {
          transition(live, 'cancelled', '原任务已修改、撤回或不再符合模板');
          return;
        }
        live.backend = target.backend;
        transition(live, 'running');
        return true;
      });
      if (!shouldRun) return;
      this.watch(this.flush());
      const outcome = await this.d.runner.run(target, task, signal, async () => {
        await this.store.edit(s => {
          const live = find(s);
          if (live?.status === 'running' && live.reports.length < 3) {
            live.reports.push({ id: randomUUID(), text: `个人任务 · ${task.project} / ${task.platform} · Agent 仍在处理` });
          }
        });
        this.watch(this.flush());
      }).catch(error => ({ status: signal.aborted ? 'aborted' as const : 'failed' as const, text: explain(error) }));
      await this.store.edit(s => {
        const live = find(s);
        if (live?.status === 'running') transition(live, outcome.status, outcome.text);
      });
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      release?.();
      this.current = undefined;
      this.watch(this.flush());
    }
  }

  flush(): Promise<void> {
    return this.delivery ??= this.deliver().catch(async err => {
      if (!this.closed) await this.store.edit(s => { s.deliveryError = '所有者私聊发送失败，将重试。' + explain(err); });
    }).finally(() => { this.delivery = undefined; });
  }

  private async deliver() {
    while (!this.closed) {
      const s = await this.store.read();
      const task = s.tasks.find(t => t.reports.length && t.owner === this.d.owner());
      if (!task || this.closed) return;
      const report = task.reports[0]!;
      await this.d.notify(task.owner, report.text, report.id);
      if (this.closed) return;
      await this.store.edit(current => {
        const saved = current.tasks.find(t => t.account === task.account && t.id === task.id);
        if (saved) saved.reports = saved.reports.filter(r => r.id !== report.id);
        delete current.deliveryError;
      });
    }
  }

  async stop() {
    this.lifetime.abort();
    this.access.abort();
    this.current?.abort();
    clearTimeout(this.poll);
    clearTimeout(this.deviceTimer);
    // Outbound messages have durable receipts, so the SDK need not finish
    // sending before the process exits. Agent shutdown remains awaited.
    await Promise.allSettled([this.scanWork, this.pushWork, this.worker]);
  }
}
