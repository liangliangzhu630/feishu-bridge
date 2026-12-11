import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HarnessBackend } from '../src/agent/harness';
import { writeNodeExecutable } from './helpers/node-executable';

vi.mock('../src/agent/harness-models', () => ({desktopModels: () => undefined}));

const server = `
    if (process.argv[2] === '--version') {
      console.log('dsh 1.2.3');
      process.exit(0);
    }
    require('node:assert/strict').deepEqual(process.argv.slice(2), ['--profile', 'acp']);
    require('readline').createInterface({input:process.stdin}).on('line', line => {
      const {id, method, params} = JSON.parse(line);
      const send = message => console.log(JSON.stringify({jsonrpc:'2.0', ...message}));
      if (method === 'session/prompt') {
        if (params.prompt[0].text === 'balance-test') {
          send({id, error:{code:-32603, message:'Internal error: turn failed: Insufficient Balance (request_id: balance-request)'}});
          return;
        }
        send({method:'session/update', params:{sessionId:params.sessionId,
          update:{sessionUpdate:'agent_message_chunk',content:params.prompt[0]}}});
      }
      send({id,result:{sessionId:'local',stopReason:'end_turn'}});
    });
`;

let root: string;
let command: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bridge-harness-'));
  vi.stubEnv('DSH_BIN', undefined);
  const isWin = process.platform === 'win32';
  vi.stubEnv('PATH', isWin ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin');
  vi.stubEnv(isWin ? 'USERPROFILE' : 'HOME', root);
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('APPDATA', root);
  vi.stubEnv('PNPM_HOME', undefined);
  vi.stubEnv('NPM_CONFIG_PREFIX', undefined);
  vi.stubEnv('npm_config_prefix', undefined);
  vi.stubEnv('NVM_BIN', undefined);
  const binDir = isWin
    ? join(root, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    : join(root, '.local', 'bin');
  mkdirSync(binDir, { recursive: true });
  command = writeNodeExecutable(binDir, 'dsh', server).bin;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it('creates and reloads a Harness session and streams replies', async () => {
  const backend = new HarnessBackend();
  const opts = {cwd:root,mode:'full' as const};
  await expect(backend.doctor()).resolves.toMatchObject({ ok: true, location: command, version: 'dsh 1.2.3' });
  expect(() => backend.startThread({...opts,mode:'qa'})).toThrow();
  for (const resume of [false,true]) {
    const thread = await (resume ? backend.resumeThread({...opts,sessionId:'local'}) : backend.startThread(opts));
    try {
      expect(thread.sessionId).toBe('local');
      const events = [];
      for await (const event of thread.runStreamed({text:'你好'}).events) events.push(event);
      expect(events.map(event => event.type)).toEqual(['turn_started','text_delta','done']);
      expect(events[1]).toMatchObject({delta:'你好'});
    } finally { await thread.close(); }
  }
},15000);

it('reports model account balance errors and retains the provider request ID without retrying', async () => {
  const thread = await new HarnessBackend().startThread({ cwd: root, mode: 'full' });
  try {
    const events = [];
    for await (const event of thread.runStreamed({ text: 'balance-test' }).events) events.push(event);
    expect(events.map(event => event.type)).toEqual(['turn_started', 'error']);
    expect(events[1]).toMatchObject({
      type: 'error', message: expect.stringContaining('服务账户余额不足'), willRetry: false,
    });
    expect(events[1]).toMatchObject({ message: expect.stringContaining('balance-request') });
  } finally { await thread.close(); }
});
