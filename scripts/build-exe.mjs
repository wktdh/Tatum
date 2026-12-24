// 打包 Windows 便携版 exe：Vite 构建前端 → esbuild 打包后端 → Node SEA 注入 blob → 组装运行目录
// 产物：release/Tatum/Tatum.exe + dist/ + skills/ + node_modules/(sharp 及其运行依赖) + data/
// 用法：npm run build:exe

import { existsSync, mkdirSync, rmSync, unlinkSync, cpSync, copyFileSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import sharp from 'sharp';
import { copyVideoRuntime } from './video-runtime.mjs';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { Data, Resource } from 'resedit';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = path.join(ROOT, 'build');
const DIST_DIR = path.join(ROOT, 'dist');
const RELEASE_DIR = path.join(ROOT, 'release', 'Tatum');
const RELEASE_DATA_DIR = path.join(RELEASE_DIR, 'data');
const PRESERVED_DATA_DIR = path.join(BUILD_DIR, 'release-data-preserved');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const POSTJECT_BIN = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');

function fail(message) {
  console.error(`\n[build:exe] 失败：${message}`);
  process.exit(1);
}

function run(label, cmd, args, options = {}) {
  console.log(`\n[build:exe] ${label}`);
  const result = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...options });
  if (result.status !== 0) {
    if (result.stderr) console.error(result.stderr.trim());
    if (result.stdout && options.stdio !== 'inherit') console.error(result.stdout.trim());
    fail(`${label} 退出码 ${result.status}`);
  }
  return result;
}

function ensureFile(file, message) {
  if (!existsSync(file)) fail(message);
}

function safeRemove(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    // 清理失败即停止，不改用其他删除方式绕过文件保护。
    fail(`无法清理旧目录 ${dir}：${err.message}（如果 Tatum.exe 正在运行，请先关闭；若文件保护阻止清理，请先确认保护提示）`);
  }
}

console.log('[build:exe] 打包 Tatum 便携版（Node SEA）');

// 1. 前端构建
if (!existsSync(VITE_BIN)) fail('未找到 vite，请先执行 npm install');
if (existsSync(DIST_DIR)) safeRemove(DIST_DIR);
run('构建前端（vite build）', process.execPath, [VITE_BIN, 'build'], { stdio: 'inherit' });
ensureFile(path.join(DIST_DIR, 'index.html'), '前端构建失败：缺少 dist/index.html');

// 2. 后端打包为单文件 CJS（sharp 通过 createRequire 从 exe 同级 node_modules 加载）
if (!existsSync(BUILD_DIR)) mkdirSync(BUILD_DIR, { recursive: true });
const serverCjs = path.join(BUILD_DIR, 'tatum-server.cjs');
console.log('\n[build:exe] 打包后端（esbuild）');
await build({
  entryPoints: [path.join(ROOT, 'server.mjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: serverCjs,
  define: {
    __TATUM_PACKAGED__: 'true',
    'import.meta.url': '""',
  },
  logLevel: 'warning',
});
ensureFile(serverCjs, '后端打包失败：缺少 build/tatum-server.cjs');

// 3. 生成 Node SEA blob
const seaConfig = path.join(BUILD_DIR, 'sea-config.json');
const seaBlob = path.join(BUILD_DIR, 'sea-prep.blob');
writeFileSync(
  seaConfig,
  JSON.stringify(
    {
      main: serverCjs,
      output: seaBlob,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2
  )
);
run('生成 SEA blob', process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });
ensureFile(seaBlob, 'SEA blob 生成失败');

// 4. 复制 node.exe 并注入 blob，再嵌入图标资源
const exePath = path.join(BUILD_DIR, 'Tatum.exe');
copyFileSync(process.execPath, exePath);
if (!existsSync(POSTJECT_BIN)) fail('未找到 postject，请先执行 npm install');
run(
  '注入 SEA blob（postject）',
  process.execPath,
  [POSTJECT_BIN, exePath, 'NODE_SEA_BLOB', seaBlob, '--sentinel-fuse', SEA_FUSE, '--overwrite'],
  { stdio: 'inherit' }
);
ensureFile(exePath, '可执行文件生成失败');

// 先注入 SEA 再改 PE 资源：新版 Node 的 exe 经 resedit 重写后，postject 会因重定位表越界而失败。
console.log('\n[build:exe] 从项目 logo 生成并嵌入 Windows 图标');
const iconFile = new Data.IconFile();
for (const size of [16, 24, 32, 48, 64, 128, 256]) {
  const png = await sharp(path.join(ROOT, 'public', 'tatum-logo.png'))
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  iconFile.icons.push({ data: Data.RawIconItem.from(png, size, size, 32) });
}
writeFileSync(path.join(BUILD_DIR, 'tatum.ico'), Buffer.from(iconFile.generate()));

const executable = NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
const resources = NtExecutableResource.from(executable);
const iconGroups = Resource.IconGroupEntry.fromEntries(resources.entries);
for (const group of iconGroups.length ? iconGroups : [{ id: 1, lang: 1033 }]) {
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    group.id,
    group.lang,
    iconFile.icons.map((icon) => icon.data)
  );
}
resources.outputResource(executable);
writeFileSync(exePath, Buffer.from(executable.generate()));
ensureFile(exePath, '可执行文件生成失败');

// 5. 组装 release/Tatum
console.log('\n[build:exe] 组装运行目录 release/Tatum');
// Keep local API settings and batch state when rebuilding the executable. The
// release directory is regenerated on every build, but user data belongs to
// the user and must survive code updates.
if (existsSync(PRESERVED_DATA_DIR)) safeRemove(PRESERVED_DATA_DIR);
if (existsSync(RELEASE_DATA_DIR)) cpSync(RELEASE_DATA_DIR, PRESERVED_DATA_DIR, { recursive: true });
if (existsSync(RELEASE_DIR)) safeRemove(RELEASE_DIR);
mkdirSync(RELEASE_DIR, { recursive: true });
copyFileSync(exePath, path.join(RELEASE_DIR, 'Tatum.exe'));
cpSync(DIST_DIR, path.join(RELEASE_DIR, 'dist'), { recursive: true });

// 内置 Skill 复制；开发时自行创建的自定义 Skill 不打包
const skillsSrc = path.join(ROOT, 'skills');
if (existsSync(skillsSrc)) {
  for (const entry of readdirSync(skillsSrc)) {
    if (entry.startsWith('custom-') || entry.startsWith('.')) continue;
    const full = path.join(skillsSrc, entry);
    if (!statSync(full).isDirectory()) continue;
    cpSync(full, path.join(RELEASE_DIR, 'skills', entry), { recursive: true });
  }
}
mkdirSync(path.join(RELEASE_DIR, 'skills'), { recursive: true });

// sharp 原生模块及其运行依赖（@img/sharp-win32-x64 内含 libvips DLL 与 .node）
const runtimePackages = ['sharp', '@img/colour', '@img/sharp-win32-x64', 'detect-libc', 'semver'];
for (const pkg of runtimePackages) {
  const src = path.join(ROOT, 'node_modules', ...pkg.split('/'));
  if (!existsSync(src)) fail(`缺少运行依赖 node_modules/${pkg}，请先执行 npm install`);
  cpSync(src, path.join(RELEASE_DIR, 'node_modules', ...pkg.split('/')), { recursive: true });
}

copyVideoRuntime(RELEASE_DIR);
mkdirSync(path.join(RELEASE_DIR, 'data'), { recursive: true });
if (existsSync(PRESERVED_DATA_DIR)) {
  cpSync(PRESERVED_DATA_DIR, path.join(RELEASE_DIR, 'data'), { recursive: true });
  safeRemove(PRESERVED_DATA_DIR);
}
writeFileSync(
  path.join(RELEASE_DIR, '使用说明.txt'),
  [
    'Tatum 便携版',
    '',
    '1. 双击 Tatum.exe 启动本地服务，稍等片刻会自动打开默认浏览器（默认地址 http://localhost:5173）。',
    '2. 首次使用请点右上角齿轮，填写兼容图片与视频接口的 API Key、地址与模型 ID。',
    '3. 配置保存在同级 data/ 目录（data/settings.json），自定义 Skill 保存在 skills/ 目录。',
    '4. 运行时请保持命令行窗口开启；关闭该窗口即停止服务。',
    '5. 请勿单独移动 Tatum.exe，需与同级 dist、skills、node_modules、bin、licenses 目录放在一起。',
    '6. 端口被占用时可通过环境变量换端口启动：set PORT=5174 && Tatum.exe',
    '',
  ].join('\r\n')
);

// 6. 可选：压成 zip 方便分发（Windows 自带 tar/bsdtar）
if (process.platform === 'win32') {
  const zipPath = path.join(ROOT, 'release', 'Tatum-portable-win-x64.zip');
  const systemTar = 'C:\\Windows\\System32\\tar.exe';
  const tarBin = existsSync(systemTar) ? systemTar : 'tar';
  if (existsSync(zipPath)) unlinkSync(zipPath);
  // 本地 data/（设置里的 API Key、账号、任务与素材库）只保留给本机运行目录，
  // 不进入公开分发的压缩包，确保便携版首次启动为空白配置。
  const zip = spawnSync(tarBin, ['-a', '-c', '-f', zipPath, '--exclude', 'Tatum/data/*', '-C', path.join(ROOT, 'release'), 'Tatum'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (zip.status === 0) console.log(`\n[build:exe] 压缩包（不含 data/ 本地数据）：${zipPath}`);
  else console.warn(`\n[build:exe] 跳过 zip 压缩（${zip.error?.message || zip.stderr?.trim() || 'tar 不可用'}）`);
}

console.log(`\n[build:exe] 完成：${RELEASE_DIR}`);
console.log('  双击 release\\Tatum\\Tatum.exe 即可使用（首次启动会自动打开浏览器）。');
