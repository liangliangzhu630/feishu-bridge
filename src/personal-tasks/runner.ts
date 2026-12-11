import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { catalogById } from '../agent/catalog';
import type { AgentBackend } from '../agent/types';
import { finalMessageText, initialState, reduce } from '../card/run-state';
import { Semaphore, withIdleTimeout } from '../bot/watchdog';
import type { Runner } from './service';
import { PERSONAL_TASK_BACKENDS } from './types';

type RunnerBackend = Pick<AgentBackend, 'id' | 'supportedModes' | 'isAvailable' | 'startThread'>;

export function personalRunner(
  sema: Semaphore,
  backendFor: (id: string) => RunnerBackend,
  idle: () => number,
  fallbackCwd: string,
  defaultBackend: () => string | undefined = () => undefined,
): Runner {
  const workDir = resolve(fallbackCwd);
  return {
    async acquire(signal) {
      if (signal.aborted) return null;
      const waiter = sema.enqueue();
      const cancel = () => waiter.cancel();
      signal.addEventListener('abort', cancel, { once: true });
      try { return await waiter.acquired; } finally { signal.removeEventListener('abort', cancel); }
    },
    async selectTarget(signal) {
      const cwd = await realpath(workDir).catch(() => undefined);
      const directory = cwd && await stat(cwd).catch(() => undefined);
      if (!cwd || !directory || !directory.isDirectory()) {
        throw new Error('Bridge 的默认工作目录不可用，任务保留在队列。请检查启动目录或 FEISHU_CODEX_CWD。');
      }
      const configured = defaultBackend();
      const preferred = typeof configured === 'string' ? configured.trim() : '';
      const candidates = preferred ? [preferred] : PERSONAL_TASK_BACKENDS.map(b => b.id);
      for (const id of candidates) {
        signal.throwIfAborted();
        try {
          const backend = backendFor(id);
          if (backend.id !== id || (backend.supportedModes && !backend.supportedModes.includes('full'))) continue;
          if (!(await backend.isAvailable())) continue;
        } catch {
          continue;
        }
        signal.throwIfAborted();
        return { cwd, backend: id };
      }
      if (preferred) {
        const name = catalogById(preferred)?.displayName ?? preferred;
        throw new Error(`该机器人的默认 Agent「${name}」不可用，任务保留在队列等待。`);
      }
      throw new Error('本机尚无可用的 Codex、Claude 或 Harness。任务保留在队列，检测到可用 Agent 后自动继续。');
    },
    async run(target, task, signal, progress) {
      const abortResult = { status: 'aborted' as const, text: '任务已中止' };
      if (signal.aborted) return abortResult;
      const be = backendFor(target.backend);
      if (be.id !== target.backend || (be.supportedModes && !be.supportedModes.includes('full')))
        throw new Error('所选 Agent 无法以完全访问权限启动');
      const thread = await be.startThread({ cwd: target.cwd, mode: 'full', network: true });
      let stop!: () => void;
      const stopped = new Promise<void>(r => { stop = r; });
      signal.addEventListener('abort', stop, { once: true });
      try {
        if (signal.aborted) return abortResult;
        const run = thread.runStreamed({ text: [
          '请在当前工作目录执行以下任务。项目号和平台用于标识任务。',
          '任务要求读取本地文件时，先用本机工具定位并读取，再根据实际读取的内容作答。读取失败时说明文件名和原因。',
          '按更新点要求的格式和篇幅直接交付结果，并用验收标准核对。Bridge 会单独汇报执行状态，仅在任务明确要求时在正文汇报验收结论。',
          '',
          '【任务单】', '项目号：' + task.project,
          '平台：' + task.platform, '更新点：', task.updates, '验收标准：', task.acceptance,
        ].join('\n') });
        let state = initialState, timedOut = false, last = Date.now();
        for await (const ev of withIdleTimeout(run.events, idle(), () => { timedOut = true; }, stopped, run.lastActivity)) {
          state = reduce(state, ev);
          if (ev.type === 'error' && !ev.willRetry) break;
          if (Date.now() - last >= 120000) { last = Date.now(); await progress(); }
        }
        if (signal.aborted || timedOut) {
          const id = run.turnId();
          if (id) void thread.abort(id).catch(() => {});
          return { status: 'aborted', text: timedOut ? 'Agent 超过空闲时限' : abortResult.text };
        }
        if (state.terminal !== 'done') return { status: 'failed', text: state.errorMsg || 'Agent 未返回完成状态' };
        return { status: 'done', text: finalMessageText(state).trim() || 'Agent 已完成，未返回文字结果' };
      } finally {
        signal.removeEventListener('abort', stop);
        await thread.close();
      }
    },
  };
}
