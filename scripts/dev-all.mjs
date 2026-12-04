#!/usr/bin/env node
/**
 * Start both backend and frontend dev servers with one command.
 * Usage: node scripts/dev-all.mjs
 */

import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const colors = {
  reset: "\x1b[0m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  green: "\x1b[32m",
  red: "\x1b[31m",
};

function log(name, color, msg) {
  console.log(`${colors[color]}[${name}]${colors.reset} ${msg}`);
}

function spawnProcess(name, cmd, args, cwd, color) {
  const proc = spawn(cmd, args, {
    cwd,
    stdio: "inherit",
    // Windows 上 node 路径含空格时 shell:true 会截断参数；不依赖 shell 解析更安全
    shell: false,
    env: { ...process.env },
  });

  log(name, color, `Started (PID: ${proc.pid})`);

  proc.on("error", (err) => {
    log(name, "red", `Failed to start: ${err.message}`);
  });

  return proc;
}

function openBrowser(url) {
  const [command, ...args] = process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const proc = spawn(command, args, { windowsHide: true, stdio: 'ignore' });
  proc.on('error', () => console.log('请用启动日志中的控制台链接打开页面。'));
}

async function waitForConsole() {
  const file = join(homedir(), '.feishu-codex-bridge', 'web-token');
  for (let i = 0; i < 60; i++) {
    try {
      const token = (await readFile(file, 'utf8')).trim();
      if (token) {
        const response = await fetch('http://127.0.0.1:51847/api/state', {
          headers: { Authorization: 'Bearer ' + token },
          signal: AbortSignal.timeout(1500),
        });
        await response.text();
        if (response.ok) return token;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('未能授权连接 51847 端口的 Bridge 控制台');
}

async function waitForFrontend(frontend, frontendUrl) {
  const url = new URL('/__bridge/open', frontendUrl);
  for (let i = 0; i < 60; i++) {
    if (frontend.exitCode !== null || frontend.signalCode !== null) break;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.status === 401) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Vue 开发服务器启动失败，请检查 3000 端口和前端依赖');
}

async function main() {
  console.log(`${colors.yellow}╔══════════════════════════════════════════╗${colors.reset}`);
  console.log(`${colors.yellow}║   feishu-bridge — Full Stack Dev   ║${colors.reset}`);
  console.log(`${colors.yellow}╚══════════════════════════════════════════╝${colors.reset}\n`);

  // Start backend
  const existing = await fetch("http://127.0.0.1:51847/api/state", { signal: AbortSignal.timeout(3000) }).catch(() => null);
  await existing?.text();
  const backend = existing?.status === 401 ? undefined : spawnProcess(
    "Backend",
    process.execPath,
    ["bin/feishu-codex-bridge.mjs", "run"],
    root,
    "yellow"
  );

  const token = await waitForConsole();

  // Start frontend
  const preferredUrl = "http://localhost:3000";
  const preferred = await fetch(preferredUrl + "/__bridge/open", { signal: AbortSignal.timeout(3000) }).catch(() => null);
  await preferred?.text();
  const port = preferred ? 3001 : 3000;
  const frontendUrl = preferred?.status === 401 ? preferredUrl : "http://localhost:" + port;
  const frontendCwd = join(root, "frontend");
  const frontend = preferred?.status === 401 ? undefined : spawnProcess(
    "Frontend",
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--config", "vite.config.ts", "--port", String(port)],
    frontendCwd,
    "blue"
  );


  // Handle graceful shutdown
  const shutdown = () => {
    console.log(`\n${colors.green}Shutting down...${colors.reset}\n`);
    frontend?.kill("SIGINT");
    backend?.kill("SIGINT");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    if (frontend) await waitForFrontend(frontend, frontendUrl);
    openBrowser(frontendUrl + "/__bridge/open?token=" + encodeURIComponent(token));
  console.log(`${colors.green}✅ 浏览器已自动打开 ${frontendUrl}${colors.reset}\n`);
  } catch (error) {
    frontend?.kill("SIGINT");
    backend?.kill("SIGINT");
    throw error;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
