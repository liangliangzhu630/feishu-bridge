import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CursorAcpBackend } from '../src/agent/cursor-acp/backend';
import { locateCursorCli } from '../src/agent/cursor-acp/locate';
import type { AgentRun } from '../src/agent/types';

const rpcServer = `
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';

assert.deepEqual(process.argv.slice(2), process.env.CURSOR_TEST_VARIANT === 'grok' ? ['agent', 'stdio'] : ['acp']);
const sessionId = 'cursor-test-session';
const send = m => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }));
const reply = (id, result) => send({ id, result });
const update = update => send({ method: 'session/update', params: { sessionId, update } });
let turn;
createInterface({ input: process.stdin }).on('line', input => {
  const { id, method, params, result } = JSON.parse(input);
  switch (method) {
    case 'initialize':
      assert.equal(params.protocolVersion, 1);
      reply(id, { protocolVersion: 1, agentInfo: { version: 'fixture' }, agentCapabilities: { loadSession: true } });
      break;
    case 'session/new':
    case 'session/load':
      assert.equal(realpathSync(params.cwd), realpathSync(process.cwd()));
      if (process.env.CURSOR_TEST_AUTH === 'required') {
        send({ id, error: { code: -32000, message: 'Authentication required' } });
        break;
      }
      if (method === 'session/load') assert.equal(params.sessionId, sessionId);
      reply(id, { sessionId });
      break;
    case 'session/prompt':
      assert.equal(params.sessionId, sessionId);
      turn = id;
      if (params.prompt[0].text === 'cancel-me') break;
      update({ sessionUpdate: 'tool_call', toolCallId: 'read', title: '读取 marker.txt' });
      send({ id: 'permission', method: 'session/request_permission', params: { sessionId,
        options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }] } });
      break;
    case 'session/cancel':
      assert.equal(params.sessionId, sessionId);
      reply(turn, { stopReason: 'cancelled' });
      break;
    default:
      if (id !== 'permission') break;
      assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'once' } });
      const body = readFileSync('marker.txt', 'utf8');
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(0, 4) } });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.slice(4) } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed' });
      reply(turn, { stopReason: 'end_turn' });
  }
});
`;

const isWin = process.platform === 'win32';
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 4 });
});

async function fixture(flavor: 'cursor-agent' | 'grok', autoDiscover = false) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bridge-cursor-test-')));
  directories.push(dir);
  const cwd = join(dir, '项目 带空格');
  await mkdir(cwd);
  await writeFile(join(cwd, 'marker.txt'), '实读本机文件通过');
  const bin = autoDiscover ? join(dir, '.grok', 'bin') : dir;
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'cursor-fixture.mjs'), rpcServer);
  const command = join(bin, flavor + (isWin ? '.cmd' : ''));
  await writeFile(command, isWin
    ? '@echo off\r\n"%CURSOR_TEST_NODE%" "%~dp0cursor-fixture.mjs" %*\r\n'
    : '#!/bin/sh\nexec "$CURSOR_TEST_NODE" "$(dirname "$0")/cursor-fixture.mjs" "$@"\n', { mode: 0o755 });
  vi.stubEnv('CURSOR_TEST_NODE', process.execPath);
  vi.stubEnv('CURSOR_TEST_VARIANT', flavor);
  vi.stubEnv('CURSOR_TEST_AUTH', undefined);
  if (autoDiscover) {
    vi.stubEnv('CURSOR_AGENT_BIN', undefined);
    vi.stubEnv('GROK_HOME', join(dir, '.grok'));
    vi.stubEnv(isWin ? 'USERPROFILE' : 'HOME', dir);
    vi.stubEnv('PATH', isWin ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin');
    vi.stubEnv('LOCALAPPDATA', dir);
    vi.stubEnv('APPDATA', dir);
  } else {
    vi.stubEnv('CURSOR_AGENT_BIN', `"${command}"`);
  }
  return { cwd, command, dir };
}

async function collect(run: AgentRun) {
  const events = [];
  for await (const event of run.events) events.push(event);
  return events;
}

describe('Cursor ACP backend', () => {
  it('finds an absolute launcher and uses the chosen local directory for streamed turns, cancellation and resume', async () => {
    const { cwd, command } = await fixture('cursor-agent');
    const backend = new CursorAcpBackend();
    expect(locateCursorCli()).toMatchObject({ command, args: ['acp'] });
    expect(await backend.doctor()).toMatchObject({ ok: true, location: command, version: 'fixture' });
    expect(() => backend.startThread({ cwd, mode: 'qa' })).toThrow(/完全访问/);

    const thread = await backend.startThread({ cwd, mode: 'full' });
    const sessionId = thread.sessionId;
    try {
      const events = await collect(thread.runStreamed({ text: '读取 marker.txt' }));
      expect(events.filter(e => e.type === 'text_delta').map(e => e.delta).join('')).toBe('实读本机文件通过');
      expect(events.map(e => e.type)).toEqual(['turn_started', 'tool_use', 'text_delta', 'text_delta', 'tool_result', 'done']);
      const run = thread.runStreamed({ text: 'cancel-me' });
      await thread.abort(run.turnId()!);
      expect(await collect(run)).toEqual([
        { type: 'turn_started', turnId: run.turnId() }, { type: 'error', message: 'Cursor 任务已中止', willRetry: false },
      ]);
      expect(thread.isAlive()).toBe(true);
    } finally {
      await thread.close();
    }

    const resumed = await backend.resumeThread({ cwd, mode: 'full', sessionId });
    try {
      expect(resumed.sessionId).toBe(sessionId);
      expect((await collect(resumed.runStreamed({ text: '继续' }))).at(-1)?.type).toBe('done');
    } finally {
      await resumed.close();
    }
  }, 30_000);

  it('finds the unified CLI outside PATH and distinguishes a missing login from a missing executable', async () => {
    const { cwd, command } = await fixture('grok', true);
    vi.stubEnv('CURSOR_TEST_AUTH', 'required');
    const backend = new CursorAcpBackend();
    expect(locateCursorCli()).toMatchObject({ command, args: ['agent', 'stdio'] });
    expect(await backend.doctor()).toMatchObject({ ok: true, location: command });
    await expect(backend.startThread({ cwd, mode: 'full' })).rejects.toThrow(/grok login/);
  }, 25_000);

  it('discovers Cursor on PATH without treating an unrelated agent or the editor as the CLI', async () => {
    const { dir, command } = await fixture('cursor-agent');
    vi.stubEnv('CURSOR_AGENT_BIN', undefined);
    vi.stubEnv('PATH', '');
    vi.stubEnv(isWin ? 'USERPROFILE' : 'HOME', dir);
    vi.stubEnv('LOCALAPPDATA', dir);
    vi.stubEnv('APPDATA', dir);
    vi.stubEnv('GROK_HOME', dir);
    const unrelated = join(dir, 'other');
    await mkdir(unrelated);
    await writeFile(join(unrelated, isWin ? 'agent.cmd' : 'agent'), '', { mode: 0o755 });
    await writeFile(join(unrelated, isWin ? 'Cursor.exe' : 'cursor'), '', { mode: 0o755 });
    vi.stubEnv('PATH', unrelated);
    expect(locateCursorCli()).toBeUndefined();
    vi.stubEnv('PATH', dir);
    expect(locateCursorCli()?.command).toBe(command);
  });
});
