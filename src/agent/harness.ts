import { desktopModels, readDesktopModelName } from './harness-models';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { log } from '../core/logger';
import { readCliOutput } from '../platform/spawn';
import { AcpClient, AcpError, acpObject } from './acp/client';
import type { AgentBackend, AgentThread, AgentRun, AgentInput, BackendProbe, StartThreadOptions, ResumeThreadOptions } from './types';

import { harnessBinary as binary } from './harness-locate';
function harnessMissingHint(): string {
  return process.env.DSH_BIN?.trim()
    ? 'DSH_BIN 无效，请检查 dsh 可执行文件的路径。'
    : '未找到 dsh。请安装 DeepSeek Harness 或通过 DSH_BIN 指定本机程序。';
}

async function probeHarness(): Promise<BackendProbe> {
  const location = binary();
  if (!location) return { ok: false, version: null, hint: harnessMissingHint() };
  const version = await readCliOutput(location, ['--version'], 5000);
  return { ok: version !== null, location, version,
    hint: version ? 'Harness CLI 可启动。模型账户和余额由实际请求确认。' : 'dsh --version 执行失败，请检查此安装或设置 DSH_BIN。' };
}

function unsupported(): never { throw new Error('Harness ACP 暂不支持此操作'); }

const INSUFFICIENT_BALANCE = /\binsufficient[\s_-]+balance\b/i;

class HarnessThread implements AgentThread {
  sessionId = '';
  readonly supportsSteer = false;
  private selection?: { provider: string; model: string };
  private readonly client: AcpClient;
  private active?: { id: string; stream: PassThrough; activity: number };

  constructor(command: string, cwd: string) {
    const models = desktopModels();
    this.selection = models?.selected;
    const args = ['--profile', 'acp'];
    if (models) args.push('--patch', models.path);
    try {
      this.client = new AcpClient({
        name: 'Harness', command, args, cwd, onClose: models?.dispose,
        onNotification: (method, params) => this.receive(method, params),
        onRequest: method => method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : undefined,
      });
    } catch (error) {
      models?.dispose();
      throw error;
    }
  }

  private receive(method: string, params: Record<string, unknown>) {
    const turn = this.active;
    if (!turn || method !== 'session/update' || params.sessionId !== this.sessionId) return;
    turn.activity = Date.now();
    const update = acpObject(params.update);
    const content = acpObject(update.content);
    if (update.sessionUpdate === 'agent_message_chunk' && content.type === 'text' && typeof content.text === 'string') {
      turn.stream.write({type:'text_delta', itemId:turn.id, delta:content.text});
    }
  }

  async open(cwd: string, previous?: string) {
    const timer = setTimeout(() => void this.close(), 60000);
    try {
      const hello = await this.client.request<{ agentCapabilities?: { sessionCapabilities?: { resume?: boolean } } }>(
        'initialize', { protocolVersion: 1, clientCapabilities: {} },
      );
      const params = {cwd, mcpServers:[]};
      if (previous) {
        const method = hello.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
        await this.client.request(method, {...params, sessionId:previous});
        this.sessionId = previous;
      } else {
        this.sessionId = (await this.client.request<{ sessionId: string }>('session/new', params)).sessionId;
      }
      if (!this.sessionId) throw new Error('Harness 未返回会话 ID');
      if (this.selection) {
        await this.client.request('session/set_config_option', {
          sessionId:this.sessionId, configId:'model', value: JSON.stringify([this.selection.provider, this.selection.model]),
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
    this.client.request<{ stopReason: string }>('session/prompt', {sessionId:this.sessionId, prompt:[{type:'text', text:input.text ?? ''}]})
      .then(result => {
        if (result.stopReason !== 'end_turn') throw new Error('Harness 停止执行：' + result.stopReason);
        stream.write({type:'done', turnId:id});
      })
      .catch(error => {
        let message: string = error.message;
        const data = error instanceof AcpError ? error.data : undefined;
        const detail = typeof data === 'string' ? data : acpObject(data).message;
        if (typeof detail === 'string' && INSUFFICIENT_BALANCE.test(detail) && !INSUFFICIENT_BALANCE.test(message)) {
          message += ': ' + detail;
        }
        log.fail('agent', error, { backend: 'dsh-acp', phase: 'prompt', ...this.selection, err: message });
        if (INSUFFICIENT_BALANCE.test(message)) {
          const requestId = message.match(/\brequest[_ -]id\s*[:=]\s*([a-z\d_-]+)/i)?.[1];
          const model = this.selection ? `模型「${this.selection.model}」` : '当前模型';
          message = `DeepSeek Harness ${model}的服务账户余额不足。请检查 Harness 中该模型使用的 API Key 所属账户及余额。`
            + (requestId ? ` 请求 ID：${requestId}` : '');
        }
        stream.write({ type: 'error', message, willRetry: false });
      })
      .finally(() => { this.active = undefined; stream.end(); });
    return {events:stream, turnId:()=>id, lastActivity:()=>turn.activity};
  }

  async abort(id:string) {
    if (this.active?.id === id) this.client.notify('session/cancel', {sessionId:this.sessionId});
  }
  isAlive() { return this.client.isAlive(); }
  close() { return this.client.close(); }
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
  async isAvailable() { return (await this.doctor()).ok; }
  async listModels() { return []; }
  readModelName() { return readDesktopModelName(); }
  async listThreads() { return []; }
  readHistory = unsupported;
  private connect(opts:StartThreadOptions, previous?:string) {
    if (opts.mode !== 'full') throw new Error('Harness ACP 无法保证项目沙箱，仅支持明确选择完全访问的项目');
    const command = binary();
    if (!command) throw new Error(harnessMissingHint());
    return new HarnessThread(command, opts.cwd).open(opts.cwd, previous);
  }
  startThread(opts:StartThreadOptions) { return this.connect(opts); }
  resumeThread(opts:ResumeThreadOptions) { return this.connect(opts, opts.sessionId); }
}
