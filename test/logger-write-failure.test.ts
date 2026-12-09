import { Writable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { log } from '../src/core/logger';

const files = vi.hoisted(() => ({ mkdirSync: vi.fn(), createWriteStream: vi.fn() }));
vi.mock('node:fs', async (original) => ({ ...await original<typeof import('node:fs')>(), ...files }));

afterEach(() => vi.restoreAllMocks());

it('keeps running on an asynchronous log stream error and retries writing', async () => {
  const denied = Object.assign(new Error('Permission denied'), { code: 'EPERM' });
  const unavailable = new Writable({
    write(_chunk, _encoding, done) { setImmediate(() => done(denied)); },
  });
  const entries: string[] = [];
  const writable = new Writable({
    write(chunk, _encoding, done) {
      entries.push(chunk.toString());
      done();
    },
  });
  files.createWriteStream.mockReturnValueOnce(unavailable).mockReturnValue(writable);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  log.info('onboard', 'credentials-ok');
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('EPERM')));

  log.info('bridge', 'start');
  expect(files.createWriteStream).toHaveBeenCalledTimes(1);

  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
  log.info('bridge', 'started');
  expect(files.createWriteStream).toHaveBeenCalledTimes(2);
  expect(JSON.parse(entries[0]!)).toMatchObject({ phase: 'bridge', event: 'started' });
  expect(warn).toHaveBeenCalledTimes(1);
});
