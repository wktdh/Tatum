#!/usr/bin/env node
// Phase 0 统一质量门禁（npm run check）。
// 只做检查，不修改业务代码：语法检查 → ESLint → 稳定测试集 → 前端构建冒烟。
// 可用参数：--skip-syntax / --skip-lint / --skip-tests / --skip-build / --verbose
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flags = new Set(process.argv.slice(2));
const skip = (name) => flags.has(`--skip-${name}`);
const verbose = flags.has('--verbose');

// 当前可独立通过、无需外部服务或真实密钥的测试集（按耗时从短到长排列）。
// 说明：test-video.mjs / test-video-quality.mjs 依赖管理员初始化与登录 Cookie，尚未适配认证门禁，
// 暂不纳入默认门禁（见 docs/ARCHITECTURE-PLAN.md 技术债清单）。
const TEST_SCRIPTS = [
  { name: 'image-pixels', file: 'scripts/test-image-pixels.mjs' },
  { name: 'image-retouch', file: 'scripts/test-image-retouch.mjs' },
  { name: 'inpaint', file: 'scripts/test-inpaint.mjs' },
  { name: 'templates', file: 'scripts/test-templates.mjs' },
  { name: 'taskstore', file: 'scripts/test-taskstore.mjs' },
  { name: 'taskstore-server', file: 'scripts/test-taskstore-server.mjs' },
  { name: 'library', file: 'scripts/test-library.mjs' },
  { name: 'library-server', file: 'scripts/test-library-server.mjs' },
  { name: 'image-reference', file: 'scripts/test-image-reference.mjs' },
];

const results = [];

function run(cmd, args, { timeout = 0 } = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return { ...res, ms: Date.now() - started };
}

function tail(text, limit = 3000) {
  const s = String(text || '').trim();
  return s.length <= limit ? s : `…\n${s.slice(-limit)}`;
}

function record(name, ok, ms, detail = '') {
  results.push({ name, ok, ms, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}  (${(ms / 1000).toFixed(1)}s)${detail ? `  ${detail}` : ''}`);
}

// ---------- 1. 语法检查 ----------
function collectSyntaxTargets() {
  const files = ['server.mjs', 'vite.config.js', 'eslint.config.js'];
  const exts = new Set(['.mjs', '.js']);
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(path.join(ROOT, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (exts.has(path.extname(entry.name))) files.push(rel);
    }
  };
  for (const dir of ['server', 'lib', 'providers', 'scripts', 'public/js']) walk(dir);
  return files;
}

if (!skip('syntax')) {
  const started = Date.now();
  const files = collectSyntaxTargets();
  const failed = [];
  for (const file of files) {
    const res = run(process.execPath, ['--check', file], { timeout: 30000 });
    if (res.status !== 0) failed.push({ file, output: res.stderr || res.stdout });
  }
  if (failed.length) {
    for (const item of failed) console.error(`  ✗ ${item.file}\n${tail(item.output, 1200)}`);
    record(`syntax (${files.length} files)`, false, Date.now() - started);
  } else {
    record(`syntax (${files.length} files)`, true, Date.now() - started);
  }
}

// ---------- 2. ESLint ----------
if (!skip('lint')) {
  const eslintBin = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (!existsSync(eslintBin)) {
    record('eslint', false, 0, '未找到 eslint，请先执行 npm install');
  } else {
    const res = run(process.execPath, [eslintBin, '.'], { timeout: 180000 });
    const text = `${res.stdout || ''}\n${res.stderr || ''}`;
    const summary = text.match(/(\d+)\s+problems?\s*\((\d+)\s+errors?,\s*(\d+)\s+warnings?\)/);
    const ok = res.status === 0;
    if (!ok) console.error(tail(text, 3000));
    record(
      'eslint',
      ok,
      res.ms,
      summary ? `${summary[2]} errors, ${summary[3]} warnings` : ok ? 'clean' : 'failed'
    );
  }
}

// ---------- 3. 稳定测试集 ----------
if (!skip('tests')) {
  for (const test of TEST_SCRIPTS) {
    const res = run(process.execPath, [test.file], { timeout: 240000 });
    const ok = res.status === 0;
    const output = `${res.stdout || ''}\n${res.stderr || ''}`;
    if (ok) {
      if (verbose) console.log(tail(output, 1200));
      record(`test:${test.name}`, true, res.ms);
    } else {
      console.error(tail(output, 3000));
      record(`test:${test.name}`, false, res.ms, res.error ? String(res.error.message || res.error) : '');
    }
  }
}

// ---------- 4. 构建冒烟 ----------
if (!skip('build')) {
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const res = run(process.execPath, [viteBin, 'build'], { timeout: 300000 });
  const ok = res.status === 0;
  const output = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (!ok) console.error(tail(output, 3000));
  record('build', ok, res.ms);
}

// ---------- 汇总 ----------
const failed = results.filter((r) => !r.ok);
const totalMs = results.reduce((sum, r) => sum + r.ms, 0);
console.log('');
console.log(`检查项：${results.length}，通过：${results.length - failed.length}，失败：${failed.length}，用时 ${(totalMs / 1000).toFixed(1)}s`);
if (failed.length) {
  console.error(`未通过：${failed.map((f) => f.name).join('、')}`);
  process.exit(1);
}
console.log('全部检查通过 ✅');
