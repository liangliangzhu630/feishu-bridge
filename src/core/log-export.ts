import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { paths } from '../config/paths';
import { serviceStderrPath, serviceStdoutPath } from '../service/common';
import { bridgeVersion } from './version';

const DAILY_LOG = /^\d{4}-\d{2}-\d{2}(?:\.console)?\.log$/;
const REDACTED = '[已隐藏]';

function isCredentialField(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return /(?:token|secret|apikey|privatekey|password|devicecode|usercode|codeverifier)$/.test(normalized)
    || /^(?:authorization|cookie|setcookie|credentials)$/.test(normalized);
}

function redactText(text: string): string {
  return text
    .replace(/([?&])([\w-]+)=[^&#\s"']+/g, (match, separator: string, key: string) =>
      isCredentialField(key) || /^(?:code|state)$/i.test(key) ? `${separator}${key}=${REDACTED}` : match)
    .replace(/\bBearer\s+[a-z0-9._~+/-]+=*/gi, `Bearer ${REDACTED}`)
    .replace(/\bsk-[a-z0-9_-]{12,}/gi, REDACTED)
    .replace(/(\b([\w-]+)\b[ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;]+)/g,
      (match, prefix: string, key: string) => isCredentialField(key) ? prefix + REDACTED : match);
}

function redactLine(line: string): string {
  try {
    const data: unknown = JSON.parse(line);
    if (data && typeof data === 'object') {
      return JSON.stringify(data, (key, value: unknown) => {
        if (isCredentialField(key)) return REDACTED;
        return typeof value === 'string' ? redactText(value) : value;
      });
    }
  } catch { /* Plain-text console and service logs use the same text redaction. */ }
  return redactText(line);
}

async function* reportLines(files: string[], createdAt: Date): AsyncGenerator<string> {
  yield `\uFEFFFeishu Bridge ${bridgeVersion()} · ${process.platform}/${process.arch}\n${createdAt.toISOString()}\n`;
  if (!files.length) yield '\n当前没有已保存的运行日志。\n';

  for (const file of files) {
    try {
      if (!(await lstat(file)).isFile()) continue;
      const handle = await open(file, 'r');
      try {
        const { size } = await handle.stat();
        yield `\n===== ${basename(file)} =====\n`;
        if (size === 0) continue;
        let pending = '';
        // Limit each read to the size at opening so an actively written log
        // cannot keep an export running indefinitely.
        for await (const chunk of handle.createReadStream({ encoding: 'utf8', end: size - 1, autoClose: false })) {
          const lines = (pending + chunk).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) yield redactLine(line.replace(/\r$/, '')) + '\n';
        }
        if (pending) yield redactLine(pending) + '\n';
      } finally {
        await handle.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '读取失败';
      yield `\n[${basename(file)} 无法读取（${code}）]\n`;
    }
  }
}

/** Save all retained Bridge logs to a uniquely named local TXT file. */
export async function exportLogs(logDirOverride?: string): Promise<string> {
  const logDir = logDirOverride ?? join(paths.appDir, 'logs');
  const directory = join(logDir, 'exports');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error('日志导出路径必须是普通目录');
  const entries = await readdir(logDir, { withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && DAILY_LOG.test(entry.name))
    .map(entry => join(logDir, entry.name)).sort();
  if (logDirOverride === undefined) {
    for (const file of [serviceStdoutPath(), serviceStderrPath()]) {
      try {
        if ((await lstat(file)).isFile()) files.push(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') files.push(file);
      }
    }
  }

  const now = new Date();
  const date = now.toISOString().replace(/[:.]/g, '-');
  const file = join(directory, `feishu-bridge-logs-${date}-${randomUUID().slice(0, 8)}.txt`);
  const partial = file + '.partial';
  try {
    await pipeline(reportLines(files, now), createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
    await rename(partial, file);
    return file;
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {});
    throw error;
  }
}
