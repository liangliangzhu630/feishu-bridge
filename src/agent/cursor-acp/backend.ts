import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { log } from '../../core/logger';
import { bridgeVersion } from '../../core/version';
import { AcpClient, AcpError, acpObject } from '../acp/client';
import type {
  AgentBackend, AgentInput, AgentRun, AgentThread, BackendProbe, ResumeThreadOptions, StartThreadOptions,
} from '../types';
import { locateCursorCli, type CursorLauncher } from './locate';

const BACKEND_ID = 'cursor-acp';
const CONNECT_TIMEOUT_MS = 10_000;
const CANCEL_TIMEOUT_MS = 4000;

interface Initialization {
  protocolVersion: number;
  agentInfo?: { version?: string };
  agentCapabilities?: { loadSession?: boolean };
}

async function initialize(client: AcpClient): Promise<Initialization> {
  const result = await client.request<Initialization>('initialize', {
    protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'feishu-bridge', version: bridgeVersion() },
  });
  if (result?.protocolVersion !== 1) throw new Error('Cursor CLI 未接受 ACP v1 协议');
  return result;
}

function cursorError(error: unknown, launcher: CursorLauncher): Error {
  if (error instanceof AcpError && error.code === -32000) {
    return new Error(`${launcher.name} 需要登录，请在本机终端执行 ${launcher.login}`, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

async function probe(launcher: CursorLauncher): Promise<BackendProbe> {
  let client: AcpClient | undefined;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void client?.close();
  }, CONNECT_TIMEOUT_MS);
  try {
    client = new AcpClient({ ...launcher, cwd: process.cwd(), onStderr: () => {} });
    const hello = await initialize(client);
    return {
      ok: true, version: hello.agentInfo?.version ?? null, location: launcher.command,
      hint: `${launcher.name} ACP 可启动。使用本机 CLI 的登录和模型配置。`,
    };
  } catch (error) {
    return {
      ok: false, version: null, location: launcher.command,
      hint: timedOut ? `${launcher.name} ACP 握手超时` : cursorError(error, launcher).message,
    };
  } finally {
    clearTimeout(timer);
    await client?.close();
  }
}

let cachedProbe: { command: string; expires: number; result: Promise<BackendProbe> } | undefined;

function unsupported(): never { throw new Error('Cursor ACP 暂不支持此操作'); }

interface ActiveTurn { id: string; activity: number; stream: PassThrough; cancelTimer?: NodeJS.Timeout }

class CursorThread implements AgentThread {
  sessionId = '';
  readonly supportsSteer = false;
  private readonly client: AcpClient;
  private active?: ActiveTurn;

  constructor(private readonly launcher: CursorLauncher, private readonly cwd: string) {
    this.client = new AcpClient({
      ...launcher, cwd,
      onNotification: (method, params) => this.receive(method, params),
      onRequest: (method, params) => this.handleRequest(method, params),
      onStderr: text => {
        if (text.trim()) log.info('agent', 'cursor-stderr', { backend: BACKEND_ID, line: text.trim().slice(0, 300) });
      },
    });
  }

  async open(previous?: string): Promise<AgentThread> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void this.close();
    }, CONNECT_TIMEOUT_MS);
    try {
      const hello = await initialize(this.client);
      const params = { cwd: this.cwd, mcpServers: [] };
      if (previous) {
        if (!hello.agentCapabilities?.loadSession) throw new Error('此版本的 Cursor CLI 无法恢复会话');
        await this.client.request('session/load', { ...params, sessionId: previous });
        this.sessionId = previous;
      } else {
        const session = await this.client.request<{ sessionId: string }>('session/new', params);
        if (typeof session?.sessionId !== 'string' || !session.sessionId) throw new Error('Cursor CLI 未返回会话 ID');
        this.sessionId = session.sessionId;
      }
      return this;
    } catch (error) {
      await this.close();
      throw timedOut ? new Error('Cursor CLI 建立会话超时') : cursorError(error, this.launcher);
    } finally {
      clearTimeout(timer);
    }
  }

  private receive(method: string, params: Record<string, unknown>) {
    const turn = this.active;
    if (!turn || method !== 'session/update' || params.sessionId !== this.sessionId) return;
    turn.activity = Date.now();
    const update = acpObject(params.update);
    const content = acpObject(update.content);
    if (update.sessionUpdate === 'agent_message_chunk' && content.type === 'text' && typeof content.text === 'string') {
      turn.stream.write({ type: 'text_delta', itemId: turn.id, delta: content.text });
    }
    if (typeof update.toolCallId !== 'string') return;
    if (update.sessionUpdate === 'tool_call') {
      turn.stream.write({ type: 'tool_use', itemId: update.toolCallId,
        title: typeof update.title === 'string' ? update.title : 'Cursor 工具调用' });
    } else if (update.sessionUpdate === 'tool_call_update' && (update.status === 'completed' || update.status === 'failed')) {
      turn.stream.write({ type: 'tool_result', itemId: update.toolCallId, exitCode: update.status === 'completed' ? 0 : 1 });
    }
  }

  private handleRequest(method: string, params: Record<string, unknown>): unknown {
    if (method !== 'session/request_permission') return;
    const turn = this.active;
    if (turn && !turn.cancelTimer && params.sessionId === this.sessionId) {
      turn.activity = Date.now();
      // Cursor only starts for projects that explicitly grant full access.
      // Approve this tool call if the CLI offers a one-time approval option.
      const options: unknown[] = Array.isArray(params.options) ? params.options : [];
      const option = options.map(acpObject).find(item => item.kind === 'allow_once');
      if (typeof option?.optionId === 'string') return { outcome: { outcome: 'selected', optionId: option.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  }

  runStreamed(input: AgentInput): AgentRun {
    if (this.active) throw new Error('Cursor 正在执行任务');
    if (input.images?.length) throw new Error('Cursor 接入暂时只接收文本，可在任务中提供本地文件路径');
    const turn: ActiveTurn = { id: randomUUID(), stream: new PassThrough({ objectMode: true }), activity: Date.now() };
    this.active = turn;
    turn.stream.write({ type: 'turn_started', turnId: turn.id });
    void this.client.request<{ stopReason: string }>('session/prompt', {
      sessionId: this.sessionId, prompt: [{ type: 'text', text: input.text ?? '' }],
    }).then(result => {
      if (turn.cancelTimer || result.stopReason === 'cancelled') throw new Error('Cursor 任务已中止');
      if (result.stopReason !== 'end_turn') throw new Error('Cursor 停止执行（' + result.stopReason + '）');
      turn.stream.write({ type: 'done', turnId: turn.id });
    }).catch(error => {
      const err = cursorError(error, this.launcher);
      if (!turn.cancelTimer) log.fail('agent', err, { backend: BACKEND_ID, phase: 'prompt' });
      turn.stream.write({ type: 'error', message: turn.cancelTimer ? 'Cursor 任务已中止' : err.message, willRetry: false });
    }).finally(() => {
      clearTimeout(turn.cancelTimer);
      this.active = undefined;
      turn.stream.end();
    });
    return { events: turn.stream, turnId: () => turn.id, lastActivity: () => turn.activity };
  }

  async abort(turnId: string) {
    const turn = this.active;
    if (turn?.id !== turnId || turn.cancelTimer) return;
    turn.cancelTimer = setTimeout(() => void this.close(), CANCEL_TIMEOUT_MS);
    turn.cancelTimer.unref();
    this.client.notify('session/cancel', { sessionId: this.sessionId });
  }

  isAlive() { return this.client.isAlive(); }
  close() { return this.client.close(); }
  runGoal = unsupported;
  clearGoal = unsupported;
  compact = unsupported;
  steer = unsupported;
}

export class CursorAcpBackend implements AgentBackend {
  readonly id = BACKEND_ID;
  readonly displayName = 'Cursor CLI';
  readonly supportedModes = ['full'] as const;
  readonly capabilities = { goal: false, steer: false, compact: false, resume: false, approvals: false };

  async doctor(opts?: { force?: boolean }): Promise<BackendProbe> {
    const launcher = locateCursorCli();
    if (!launcher) {
      return { ok: false, version: null, hint: process.env.CURSOR_AGENT_BIN
        ? 'CURSOR_AGENT_BIN 路径无效，请填写本机 Cursor CLI 可执行文件的完整路径。'
        : '请安装 Cursor CLI 或 Grok Build，或用 CURSOR_AGENT_BIN 指定本机程序。' };
    }
    const now = Date.now();
    if (!opts?.force && cachedProbe?.command === launcher.command && cachedProbe.expires > now) return cachedProbe.result;
    const result = probe(launcher);
    cachedProbe = { command: launcher.command, expires: now + 20_000, result };
    return result;
  }

  async isAvailable() { return (await this.doctor()).ok; }
  async listModels() { return []; }
  async listThreads() { return []; }
  async readHistory() { return { turns: [], totalTurns: 0 }; }
  private connect(opts: StartThreadOptions, previous?: string) {
    if (opts.mode !== 'full') throw new Error('Cursor ACP 仅支持明确设置为完全访问的可信项目');
    const launcher = locateCursorCli();
    if (!launcher) throw new Error('未找到本机 Cursor CLI，请安装或设置 CURSOR_AGENT_BIN');
    return new CursorThread(launcher, resolve(opts.cwd)).open(previous);
  }
  startThread(opts: StartThreadOptions) { return this.connect(opts); }
  resumeThread(opts: ResumeThreadOptions) { return this.connect(opts, opts.sessionId); }
}
