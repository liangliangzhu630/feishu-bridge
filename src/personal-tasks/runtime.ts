import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { LarkChannel } from '@larksuiteoapi/node-sdk';
import { botDir, paths } from '../config/paths';
import { sealLocalSecret, unsealLocalSecret } from '../config/keystore';
import { resolveOwner, type AppConfig } from '../config/schema';
import { atomicFile, TaskStore } from './store';
import { feishuSource } from './feishu';
import { PersonalTasks, type Runner } from './service';
import type { Token } from './types';

export function createPersonalTasks(cfg: AppConfig, secret: string, channel: LarkChannel, runner: Runner) {
  const app = cfg.accounts.app, dir = botDir(app.id), credentials = join(dir, 'personal-oauth.enc');
  return new PersonalTasks({
    store: new TaskStore(dir, join(paths.appDir, 'personal-task-claims'), app.id),
    source: feishuSource(app.id, secret, app.tenant), owner: () => resolveOwner(cfg), runner,
    tokens: {
      async read() {
        try { return JSON.parse(await unsealLocalSecret(await readFile(credentials, 'utf8'))) as Token; }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
      },
      async write(token) {
        if (!token) { await rm(credentials, { force: true }); return; }
        await atomicFile(credentials, await sealLocalSecret(JSON.stringify(token)));
      },
    },
    async notify(owner, text, uuid) {
      if (owner !== resolveOwner(cfg)) throw new Error('机器人所有者已变化');
      const res = await channel.rawClient.im.v1.message.create({ params: { receive_id_type: 'open_id' },
        data: { receive_id: owner, msg_type: 'text', content: JSON.stringify({ text }), uuid } });
      if (res.code !== 0) throw new Error('飞书回执失败，请检查机器人私聊权限');
    },
  });
}
