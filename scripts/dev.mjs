// 开发模式启动器（npm run dev）：
//   · 前端：Vite dev server 监听 5173（HMR、/api 代理到 API 端口）
//   · 后端：node --watch server.mjs，监听 5174（改 server.mjs / lib / providers 自动重启）
// 打开 http://localhost:5173 即可，浏览器里所有 /api 请求由 Vite 转发给本机 Node 服务。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_PORT = Number(process.env.TATUM_API_PORT || 5174);
const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

if (!existsSync(viteBin)) {
  console.error('未找到 vite，请先在项目目录执行 npm install');
  process.exit(1);
}

const children = [];
function run(cmd, args, env) {
  const child = spawn(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}

const api = run(process.execPath, ['--watch', 'server.mjs'], { PORT: String(API_PORT) });
const web = run(process.execPath, [viteBin], { TATUM_API_PORT: String(API_PORT) });

let stopping = false;
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid);
    } catch {}
  }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) killTree(child.pid);
  process.exitCode = code;
  // 给子进程一点清理时间
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
web.on('exit', (code) => shutdown(code ?? 0));
api.on('exit', (code) => {
  if (code) {
    console.error(`\n  [dev] 后端进程退出（code=${code}），关闭开发服务`);
    shutdown(code);
  }
});
