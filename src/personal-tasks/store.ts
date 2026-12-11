import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { State } from './types';

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const initial = (): State => ({ version: 1, templates: [], tasks: [], ignored: [] });
const file = (dir: string) => join(dir, 'personal-tasks.json');
export async function readState(dir: string): Promise<State> {
  try {
    const s = JSON.parse(await readFile(file(dir), 'utf8'));
    if (s?.version !== 1 || !Array.isArray(s.tasks) || !Array.isArray(s.ignored) || !Array.isArray(s.templates))
      throw new Error('个人任务状态文件无效，保留原文件，已停止执行');
    return s;
  } catch (err) { if (missing(err)) return initial(); throw err; }
}
export async function atomicFile(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
    // Windows antivirus and concurrent console reads can briefly keep a
    // handle open to either file. Retain the original until replace succeeds.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
        await sleep(25 * 2 ** attempt);
      }
    }
  } finally { await rm(tmp, { force: true }); }
}
// Only the existing bot worker holds its instance lock. Web/supervisor readers
// use readState and route all mutations to the owner of that lock via admin IPC.
export class TaskStore {
  private tail = Promise.resolve();
  constructor(readonly dir: string, readonly ledger: string, readonly bot: string) {}
  read() { return readState(this.dir); }
  edit<T>(fn: (s: State) => T | Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const s = await this.read();
      const before = JSON.stringify(s);
      const result = await fn(s);
      const after = JSON.stringify(s);
      if (before !== after) await atomicFile(file(this.dir), after);
      return result;
    });
    this.tail = run.then(() => {}, () => {});
    return run;
  }
  /** Publish a complete claim atomically across bot processes. If this worker
   * dies before writing its task, its unadvanced cursor can finish the claim. */
  async claim(account: string, id: string): Promise<boolean> {
    const hash = createHash('sha256').update(JSON.stringify([account, id])).digest('hex');
    await mkdir(this.ledger, { recursive: true, mode: 0o700 });
    const dest = join(this.ledger, hash), tmp = join(this.ledger, randomUUID() + '.tmp');
    try {
      await writeFile(tmp, this.bot, { mode: 0o600, flag: 'wx' });
      try { await link(tmp, dest); return true; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      return await readFile(dest, 'utf8') === this.bot;
    } finally { await rm(tmp, { force: true }); }
  }
}
