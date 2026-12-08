import { desktopModels, readDesktopModelName } from './harness-models';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { spawnProcess, spawnProcessSync, killProcessGroup } from '../platform/spawn';
import type { AgentBackend, AgentThread, AgentRun, AgentInput, StartThreadOptions, ResumeThreadOptions } from './types';

import { harnessBinary as binary } from './harness-locate';
export function probeHarness() {
  const result = spawnProcessSync(binary(), ['--version'], { timeout: 4000, encoding: 'utf8' });
  const ok = result.status === 0;
  return { ok, location: binary(), version: ok ? String(result.stdout).trim() : null,
    hint: ok ? '已发现 Harness CLI；模型配置会在首次任务时确认' : '请安装 DSH 或设置 DSH_BIN 后重启 Bridge' };
}

function unsupported(): never { throw new Error('Harness ACP 暂不支持此操作'); }

class HarnessThread implements AgentThread {
  sessionId = '';
  readonly supportsSteer = false;
  private selection?: string;
  private child;
  private alive = true;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  private active?: { id: string; stream: PassThrough; activity: number };

  constructor(cwd: string) {
    const models = desktopModels();
    this.selection = models?.selection;
    const args = ['--profile', 'acp'];
    if (models) args.push('--patch', models.path);
    this.child = spawnProcess(binary(), args, {
      cwd, detached: process.platform !== 'win32', stdio: ['pipe','pipe','inherit'],
    });
    if (models) this.child.once('close', models.dispose);
    this.child.on('error', error => this.fail(error));
    this.child.stdin!.on('error', error => this.fail(error));
    this.child.on('exit', () => this.fail(new Error('Harness 进程已退出')));
    createInterface({ input: this.child.stdout! }).on('line', line => {
      try { this.receive(JSON.parse(line)); }
      catch { this.fail(new Error('Harness ACP 返回无效消息')); }
    });
  }

  private fail(error: Error) {
    this.alive = false;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private send(message: object) {
    this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  private request(method: string, params: object): Promise<any> {
    if (!this.alive) return Promise.reject(new Error('Harness 已断开'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.send({id, method, params});
    });
  }

  private receive(message: any) {
    const {id, method, params, result, error} = message;
    if (!method) {
      const request = this.pending.get(id);
      this.pending.delete(id);
      if (error) request?.reject(new Error(error.message));
      else request?.resolve(result);
      return;
    }
    if (id != null) {
      if (method === 'session/request_permission') {
        this.send({id, result: {outcome: {outcome: 'cancelled'}}});
      } else this.send({id, error: {code: -32601, message: 'Unsupported client method'}});
      return;
    }
    const turn = this.active;
    if (!turn || method !== 'session/update' || params.sessionId !== this.sessionId) return;
    turn.activity = Date.now();
    const update = params.update;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      turn.stream.write({type:'text_delta', itemId:turn.id, delta:update.content.text});
    }
  }

  async open(cwd: string, previous?: string) {
    const timer = setTimeout(() => void this.close(), 60000);
    try {
      const hello = await this.request('initialize', {protocolVersion:1, clientCapabilities:{}});
      const params = {cwd, mcpServers:[]};
      if (previous) {
        const method = hello.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
        await this.request(method, {...params, sessionId:previous});
        this.sessionId = previous;
      } else {
        this.sessionId = (await this.request('session/new', params)).sessionId;
      }
      if (!this.sessionId) throw new Error('Harness 未返回会话 ID');
      if (this.selection) {
        await this.request('session/set_config_option', {
          sessionId:this.sessionId, configId:'model', value:this.selection,
        });
      }
      return this;
    } catch (error) {
      await this.close();
      throw error;
    } finally { clearTimeout(timer); }
  }

  runStreamed(input: AgentInput): AgentRun {
    if (this.active) throw new Error('Harness 正在执行任务');
    if (input.images?.length) throw new Error('Harness 当前只接收文本，请提供本地文件路径');
    const id = randomUUID();
    const stream = new PassThrough({objectMode:true});
    const turn = {id, stream, activity:Date.now()};
    this.active = turn;
    stream.write({type:'turn_started', turnId:id});
    this.request('session/prompt', {sessionId:this.sessionId, prompt:[{type:'text', text:input.text ?? ''}]})
      .then(result => {
        if (result.stopReason !== 'end_turn') throw new Error('Harness 停止执行：' + result.stopReason);
        stream.write({type:'done', turnId:id});
      })
      .catch(error => stream.write({type:'error', message:error.message, willRetry:false}))
      .finally(() => { this.active = undefined; stream.end(); });
    return {events:stream, turnId:()=>id, lastActivity:()=>turn.activity};
  }

  async abort(id:string) {
    if (this.active?.id === id) this.send({method:'session/cancel', params:{sessionId:this.sessionId}});
  }
  isAlive() { return this.alive; }
  async close() {
    this.fail(new Error('Harness 会话已关闭'));
    this.child.stdin?.end();
    await killProcessGroup(this.child.pid, () => this.child.exitCode !== null || this.child.signalCode !== null);
  }
  runGoal = unsupported;
  clearGoal = unsupported;
  compact = unsupported;
  steer = unsupported;
}

export class HarnessBackend implements AgentBackend {
  readonly id = 'dsh-acp';
  readonly displayName = 'DeepSeek Harness';
  readonly supportedModes = ['full'] as const;
  readonly capabilities = {goal:false, steer:false, compact:false, resume:false, approvals:false};
  async doctor() { return probeHarness(); }
  async isAvailable() { return probeHarness().ok; }
  async listModels() { return []; }
  readModelName() { return readDesktopModelName(); }
  async listThreads() { return []; }
  readHistory = unsupported;
  private connect(opts:StartThreadOptions, previous?:string) {
    if (opts.mode !== 'full') throw new Error('Harness ACP 无法保证项目沙箱，仅支持明确选择完全访问的项目');
    return new HarnessThread(opts.cwd).open(opts.cwd, previous);
  }
  startThread(opts:StartThreadOptions) { return this.connect(opts); }
  resumeThread(opts:ResumeThreadOptions) { return this.connect(opts, opts.sessionId); }
}
