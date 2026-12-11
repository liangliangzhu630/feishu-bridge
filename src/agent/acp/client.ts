import { createInterface } from 'node:readline';
import { killProcessGroup, spawnProcess } from '../../platform/spawn';

export function acpObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export class AcpError extends Error {
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message);
    this.name = 'AcpError';
  }
}

type AcpHandler = (method: string, params: Record<string, unknown>) => unknown;

/** ACP transports newline-delimited JSON-RPC over a local subprocess. */
export class AcpClient {
  private readonly process;
  private readonly lines;
  private alive = true;
  private nextId = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private closing?: Promise<void>;

  constructor(private readonly opts: {
    name: string;
    command: string;
    args: readonly string[];
    cwd: string;
    onNotification?: AcpHandler;
    onRequest?: AcpHandler;
    onStderr?: (text: string) => void;
    onClose?: () => void;
  }) {
    const child = spawnProcess(opts.command, opts.args, {
      cwd: opts.cwd, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', opts.onStderr ? 'pipe' : 'inherit'],
    });
    this.process = child;
    this.lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    this.lines.on('line', line => {
      if (!line.trim()) return;
      try { this.receive(acpObject(JSON.parse(line))); }
      catch {
        this.fail(new Error(opts.name + ' ACP 返回无效消息'));
        void this.close();
      }
    });
    if (opts.onStderr) {
      child.stderr?.setEncoding('utf8').on('data', opts.onStderr);
    }
    child.on('error', error => this.fail(error));
    child.stdin!.on('error', error => this.fail(error));
    child.once('close', code => {
      this.fail(new Error(`${opts.name} 进程已退出（${code ?? '未知退出码'}）`));
      opts.onClose?.();
    });
  }

  isAlive(): boolean { return this.alive; }

  request<T>(method: string, params: object): Promise<T> {
    if (!this.alive) return Promise.reject(new Error(this.opts.name + ' 已断开'));
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    }) as Promise<T>;
  }

  notify(method: string, params: object): void {
    if (this.alive) this.send({ method, params });
  }

  close(): Promise<void> {
    this.closing ??= this.stop();
    return this.closing;
  }

  private async stop() {
    this.fail(new Error(this.opts.name + ' 会话已关闭'));
    const hasExited = () => this.process.exitCode !== null || this.process.signalCode !== null;
    // Keep the Windows command wrapper alive until taskkill has traversed its
    // tree. Cursor's PowerShell and Node helpers can outlive an EOF or a host exit.
    if (process.platform === 'win32' && !hasExited()) await killProcessGroup(this.process.pid, hasExited);
    this.lines.close();
    this.process.stdin?.end();
    if (process.platform !== 'win32') await killProcessGroup(this.process.pid, hasExited);
  }

  private fail(error: Error) {
    this.alive = false;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private send(message: object) {
    this.process.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  private receive(message: Record<string, unknown>) {
    if (!this.alive) return;
    const { id, method, params, result, error } = message;
    if (typeof method === 'string') {
      if (typeof id !== 'number' && typeof id !== 'string') {
        this.opts.onNotification?.(method, acpObject(params));
        return;
      }
      const answer = this.opts.onRequest?.(method, acpObject(params));
      this.send(answer === undefined
        ? { id, error: { code: -32601, message: 'Unsupported client method' } }
        : { id, result: answer });
      return;
    }
    if (typeof id !== 'number') return;
    const request = this.pending.get(id);
    this.pending.delete(id);
    if (error) {
      const details = acpObject(error);
      request?.reject(new AcpError(String(details.message ?? 'ACP 请求失败'),
        typeof details.code === 'number' ? details.code : undefined, details.data));
    } else request?.resolve(result);
  }
}
