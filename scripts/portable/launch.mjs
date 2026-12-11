import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { access, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const base = dirname(fileURLToPath(import.meta.url));
const entry = join(base, 'app', 'bin', 'feishu-codex-bridge.mjs');
const vueDir = join(base, 'web');
const dataDir = resolve(process.env.FEISHU_BRIDGE_DATA_DIR?.trim() || join(homedir(), '.feishu-codex-bridge'));
const discovery = join(dataDir, 'web-console.json');
let terminalLog;
let terminalLogDate;

function saveTerminalOutput(chunk) {
  const date = new Date().toISOString().slice(0, 10);
  if (date !== terminalLogDate) {
    terminalLog?.end();
    terminalLog = undefined;
    terminalLogDate = date;
    const dir = join(dataDir, 'logs');
    try {
      mkdirSync(dir, { recursive: true });
      const stream = createWriteStream(join(dir, date + '.console.log'), { flags: 'a', mode: 0o600 });
      terminalLog = stream;
      stream.on('error', error => {
        if (terminalLog === stream) terminalLog = undefined;
        console.error('终端日志写入失败（' + (error.code ?? error.message) + '）。');
      });
    } catch (error) {
      console.error('终端日志目录无法打开（' + (error.code ?? error.message) + '）。');
    }
  }
  terminalLog?.write(chunk);
}

function launcherMessage(message, isError = false) {
  if (isError) console.error(message);
  else console.log(message);
  saveTerminalOutput(message + '\n');
}

async function readConsole() {
  try {
    const d = JSON.parse(await readFile(discovery, 'utf8'));
    if (Number.isInteger(d.port) && d.port > 0 && d.port <= 65535
        && Number.isInteger(d.pid) && d.pid > 0 && typeof d.token === 'string' && d.token) return d;
  } catch { /* The backend may still be publishing its discovery record. */ }
}

function baseUrl(d) {
  return `http://127.0.0.1:${d.port}`;
}

async function isResponding(d) {
  if (!d) return false;
  try {
    process.kill(d.pid, 0);
    const response = await fetch(baseUrl(d) + '/api/state', {
      headers: { Authorization: 'Bearer ' + d.token },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

function openBrowser(url) {
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    windowsHide: true, stdio: 'ignore', shell: false,
  });
  browser.once('error', () => launcherMessage('浏览器未能自动打开，请使用本窗口中的控制台链接。', true));
  browser.unref();
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此试用包适用于 Windows x64。');
  await Promise.all([access(entry), access(join(vueDir, 'index.html'))]);
  if (await isResponding(await readConsole())) {
    throw new Error('当前用户已经运行了一个 Bridge。请先关闭原来的启动窗口或停止原服务，再启动试用版。');
  }

  const workspace = resolve(process.env.FEISHU_CODEX_CWD?.trim() || join(base, 'workspace'));
  await mkdir(workspace, { recursive: true });
  const env = { ...process.env, FEISHU_BRIDGE_WEB_DIR: vueDir, FEISHU_BRIDGE_DATA_DIR: dataDir, FEISHU_CODEX_CWD: workspace };
  const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'Path';
  env[pathKey] = [join(base, 'runtime'), env[pathKey]].filter(Boolean).join(delimiter);

  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--bridge-child'], {
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let ended = false;
  let stopping = false;
  let stopDeadline;
  const exited = new Promise(resolve => {
    child.once('error', error => { ended = true; resolve({ error }); });
    child.once('close', code => { ended = true; resolve({ code }); });
  });
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  child.stdout.on('data', saveTerminalOutput);
  child.stderr.on('data', saveTerminalOutput);
  child.stdin.on('error', () => {});
  function stop() {
    if (stopping || ended) return;
    stopping = true;
    child.stdin.end();
    stopDeadline = setTimeout(() => { if (!ended) child.kill(); }, 12_000);
    stopDeadline.unref();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdin.once('end', stop);
  process.stdin.resume();

  try {
    const deadline = Date.now() + 60_000;
    while (!ended && !stopping && Date.now() < deadline) {
      const d = await readConsole();
      if (d?.pid === child.pid && await isResponding(d)) {
        const url = baseUrl(d) + '/?token=' + encodeURIComponent(d.token);
        launcherMessage('试用版控制台已就绪。按 Ctrl+C 可停止 Bridge。');
        if (process.stdout.isTTY) console.log(url);
        if (process.env.FEISHU_BRIDGE_NO_BROWSER !== '1') openBrowser(url);
        const result = await exited;
        if (result.error) throw result.error;
        process.exitCode = stopping ? 0 : (result.code ?? 1);
        return;
      }
      await sleep(350);
    }
    if (stopping) { await exited; return; }
    if (ended) {
      const result = await exited;
      throw result.error ?? new Error(`Bridge 在网页就绪前退出（退出码 ${result.code ?? '未知'}）。请查看上面的启动日志。`);
    }
    throw new Error('Bridge 控制台启动超时，请查看上面的启动日志。');
  } finally {
    stop();
    await exited;
    clearTimeout(stopDeadline);
    process.stdin.pause();
  }
}

if (process.argv[2] === '--bridge-child') {
  // A pipe makes first-run setup use the Vue console. EOF also gives the child
  // a graceful stop when the launcher's Windows console has closed.
  process.stdin.once('end', () => {
    if (process.listenerCount('SIGTERM')) process.emit('SIGTERM');
    else process.exit(0);
  });
  process.stdin.resume();
  process.argv = [process.execPath, entry, 'run'];
  await import(pathToFileURL(entry).href);
} else {
  saveTerminalOutput('[' + new Date().toISOString() + '] 启动 Feishu Bridge\n');
  try {
    await main();
  } catch (error) {
    launcherMessage(error instanceof Error ? error.message : String(error), true);
    process.exitCode = 1;
  } finally {
    if (terminalLog) {
      terminalLog.end();
      await finished(terminalLog).catch(() => {});
    }
  }
}
