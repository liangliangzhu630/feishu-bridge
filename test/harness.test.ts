import { expect, it, vi } from 'vitest';
import { HarnessBackend } from '../src/agent/harness';

vi.mock('../src/agent/harness-models', () => ({desktopModels: () => undefined}));
vi.mock('../src/platform/spawn', async importOriginal => {
  const real = await importOriginal<typeof import('../src/platform/spawn')>();
  const server = `
    require('readline').createInterface({input:process.stdin}).on('line', line => {
      const {id, method, params} = JSON.parse(line);
      const send = message => console.log(JSON.stringify({jsonrpc:'2.0', ...message}));
      if (method === 'session/prompt') {
        send({method:'session/update', params:{sessionId:params.sessionId,
          update:{sessionUpdate:'agent_message_chunk',content:params.prompt[0]}}});
      }
      send({id,result:{sessionId:'local',stopReason:'end_turn'}});
    });
  `;
  return {...real, spawnProcess: (_bin:string, args:string[], options:object) => {
    expect(args).toEqual(['--profile','acp']);
    return real.spawnProcess(process.execPath,['-e',server],options);
  }};
});

it('creates and reloads a Harness session and streams replies', async () => {
  const backend = new HarnessBackend();
  const opts = {cwd:process.cwd(),mode:'full' as const};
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
