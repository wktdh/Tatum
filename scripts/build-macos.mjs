// 在 macOS runner 上构建原生启动器与 Node SEA，并打包为可拖入 Applications 的 DMG。
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { build as buildBackend } from 'esbuild';
import { build as buildFrontend } from 'vite';
import sharp from 'sharp';
import { copyVideoRuntime } from './video-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = path.join(ROOT, 'build', 'macos');
const RELEASE_DIR = path.join(ROOT, 'release');
const APP_NAME = 'Tatum.app';
const APP_DIR = path.join(BUILD_DIR, APP_NAME);
const RESOURCES_DIR = path.join(APP_DIR, 'Contents', 'Resources');
const RUNTIME_DIR = path.join(RESOURCES_DIR, 'node_modules');
const ARCH = process.arch;
const SWIFT_ARCH = ARCH === 'x64' ? 'x86_64' : ARCH;
const DMG_PATH = path.join(RELEASE_DIR, `Tatum-macos-${ARCH}.dmg`);
const STAGING_DIR = path.join(BUILD_DIR, 'dmg');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function fail(message) {
  console.error(`\n[build:macos] 失败：${message}`);
  process.exit(1);
}

function run(label, command, args, options = {}) {
  console.log(`\n[build:macos] ${label}`);
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', ...options });
  if (result.status !== 0) {
    if (result.stdout) console.error(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
    fail(`${label} 退出码 ${result.status}`);
  }
  return result;
}

function removeGenerated(target) {
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
}

function copyRuntimePackage(name) {
  const source = path.join(ROOT, 'node_modules', ...name.split('/'));
  if (!existsSync(source)) fail(`缺少运行依赖 node_modules/${name}，请先执行 npm ci`);
  cpSync(source, path.join(RUNTIME_DIR, ...name.split('/')), { recursive: true });
}

if (process.platform !== 'darwin') fail('此脚本需要在 macOS 上运行');
if (!['arm64', 'x64'].includes(ARCH)) fail(`不支持的 macOS 架构：${ARCH}`);

removeGenerated(APP_DIR);
removeGenerated(STAGING_DIR);
mkdirSync(path.join(RESOURCES_DIR, 'Icon.iconset'), { recursive: true });
mkdirSync(RUNTIME_DIR, { recursive: true });
mkdirSync(STAGING_DIR, { recursive: true });
mkdirSync(RELEASE_DIR, { recursive: true });

// 构建生产前端并将后端打成 SEA，启动器和服务进程共用同一架构的 Node。
await buildFrontend({ configFile: path.join(ROOT, 'vite.config.js') });
const serverBundle = path.join(BUILD_DIR, 'tatum-server.cjs');
await buildBackend({
  absWorkingDir: ROOT,
  entryPoints: ['server.mjs'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: serverBundle,
  define: { __TATUM_PACKAGED__: 'true', 'import.meta.url': '""' },
  logLevel: 'warning',
});

const blobPath = path.join(BUILD_DIR, 'sea-prep.blob');
const configPath = path.join(BUILD_DIR, 'sea-config.json');
writeFileSync(
  configPath,
  JSON.stringify({
    main: serverBundle,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  })
);
run('生成 Node SEA', process.execPath, ['--experimental-sea-config', configPath]);

const serverExecutable = path.join(RESOURCES_DIR, 'TatumServer');
cpSync(process.execPath, serverExecutable);
run('签署 Node SEA 以便注入资源', 'codesign', ['--force', '--sign', '-', serverExecutable]);
const postject = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');
run('注入 Node SEA', process.execPath, [
  postject,
  serverExecutable,
  'NODE_SEA_BLOB',
  blobPath,
  '--macho-segment-name',
  'NODE_SEA',
  '--sentinel-fuse',
  SEA_FUSE,
  '--overwrite',
]);
run('重新签署 Node SEA', 'codesign', ['--force', '--sign', '-', serverExecutable]);

// sharp 依赖当前 runner 架构对应的原生二进制。
for (const name of [
  'sharp',
  '@img/colour',
  `@img/sharp-darwin-${ARCH}`,
  `@img/sharp-libvips-darwin-${ARCH}`,
  'detect-libc',
  'semver',
]) {
  copyRuntimePackage(name);
}

cpSync(path.join(ROOT, 'dist'), path.join(RESOURCES_DIR, 'dist'), { recursive: true });
copyVideoRuntime(RESOURCES_DIR);
const skillsPath = path.join(RESOURCES_DIR, 'skills');
mkdirSync(skillsPath, { recursive: true });
cpSync(path.join(ROOT, 'skills', 'gpt-images'), path.join(skillsPath, 'gpt-images'), { recursive: true });
cpSync(path.join(ROOT, 'public', 'tatum-logo.png'), path.join(RESOURCES_DIR, 'TatumLogo.png'));

// 生成 Dock、Finder 和 DMG 使用的多尺寸图标。
const iconSizes = [
  [16, 'icon_16x16.png'],
  [32, 'icon_16x16@2x.png'],
  [32, 'icon_32x32.png'],
  [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'],
  [256, 'icon_128x128@2x.png'],
  [256, 'icon_256x256.png'],
  [512, 'icon_256x256@2x.png'],
  [512, 'icon_512x512.png'],
  [1024, 'icon_512x512@2x.png'],
];
for (const [size, name] of iconSizes) {
  const png = await sharp(path.join(ROOT, 'public', 'tatum-logo.png'))
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  writeFileSync(path.join(RESOURCES_DIR, 'Icon.iconset', name), png);
}
run('生成 macOS 图标', 'iconutil', [
  '-c',
  'icns',
  path.join(RESOURCES_DIR, 'Icon.iconset'),
  '-o',
  path.join(RESOURCES_DIR, 'AppIcon.icns'),
]);
rmSync(path.join(RESOURCES_DIR, 'Icon.iconset'), { recursive: true, force: true });

// 由 Swift 启动器管理后台服务、首次初始化用户数据目录并打开浏览器。
const executablePath = path.join(APP_DIR, 'Contents', 'MacOS', 'TatumLauncher');
mkdirSync(path.dirname(executablePath), { recursive: true });
run('编译原生启动器', 'swiftc', [
  '-parse-as-library',
  '-O',
  '-target',
  `${SWIFT_ARCH}-apple-macos13.0`,
  path.join(ROOT, 'scripts', 'macos', 'TatumLauncher.swift'),
  '-o',
  executablePath,
]);

const info = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>TatumLauncher</string>
<key>CFBundleIdentifier</key><string>app.tatum.local</string>
<key>CFBundleName</key><string>Tatum</string>
<key>CFBundleDisplayName</key><string>Tatum</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${pkg.version}</string>
<key>CFBundleVersion</key><string>${pkg.version}</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>`;
writeFileSync(path.join(APP_DIR, 'Contents', 'Info.plist'), info);
run('签署 Tatum.app', 'codesign', ['--force', '--deep', '--sign', '-', APP_DIR]);

// 用每架构的 SEA 实际启动服务，并验证模型为空时配置接口与 sharp 缩略图正常。
const smokeRoot = path.join(BUILD_DIR, 'smoke-data');
removeGenerated(smokeRoot);
for (const name of ['data', 'dist', 'input', 'output']) mkdirSync(path.join(smokeRoot, name), { recursive: true });
cpSync(path.join(ROOT, 'dist'), path.join(smokeRoot, 'dist'), { recursive: true });
const sample = await sharp({ create: { width: 320, height: 160, channels: 3, background: '#659b39' } })
  .png()
  .toBuffer();
writeFileSync(path.join(smokeRoot, 'input', 'sample.png'), sample);
writeFileSync(path.join(smokeRoot, 'output', 'sample.png'), sample);
writeFileSync(
  path.join(smokeRoot, 'data', 'batch.json'),
  JSON.stringify({
    dirIn: path.join(smokeRoot, 'input'),
    dirOut: path.join(smokeRoot, 'output'),
    status: 'done',
    files: [{ rel: 'sample.png', out: 'sample.png', state: 'done', updatedAt: 1 }],
  })
);
const smokePort = '5198';
const smokeProcess = spawn(serverExecutable, [], {
  cwd: ROOT,
  env: { ...process.env, TATUM_ROOT: smokeRoot, TATUM_NO_OPEN: '1', PORT: smokePort },
  stdio: 'ignore',
});
const smokeExit = once(smokeProcess, 'exit');
try {
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (smokeProcess.exitCode !== null) fail('SEA 服务启动失败');
    try {
      const response = await fetch(`http://127.0.0.1:${smokePort}/api/auth/me`);
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) fail('SEA 服务未能在测试时间内启动');
  // v1.3.0 起本机接口需要登录：用首次启动生成的初始化码创建管理员并携带会话 Cookie 自检
  const setupCode = readFileSync(path.join(smokeRoot, 'data', 'auth-setup-code.txt'), 'utf8').trim();
  const setup = await fetch(`http://127.0.0.1:${smokePort}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Tatum-Local': '1' },
    body: JSON.stringify({ username: 'smokeadmin', password: 'smoke-test-password', setupCode }),
  });
  if (setup.status !== 201) fail(`macOS 发布包的管理员初始化失败（HTTP ${setup.status}）`);
  const cookie = setup.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const authHeaders = { Cookie: cookie, 'X-Tatum-Local': '1' };
  const configResponse = await fetch(`http://127.0.0.1:${smokePort}/api/config`, { headers: authHeaders });
  if (!configResponse.ok) fail(`macOS 发布包的配置接口测试失败（HTTP ${configResponse.status}）`);
  const config = await configResponse.json();
  if (config.image.configured || config.video.configured) fail('macOS 发布包不应预设模型');
  const thumbnail = await fetch(`http://127.0.0.1:${smokePort}/api/batch/image?rel=sample.png`, {
    headers: authHeaders,
  });
  if (thumbnail.status !== 200 || thumbnail.headers.get('content-type') !== 'image/webp') {
    fail('macOS 发布包的 sharp 图片缩略图测试失败');
  }
} finally {
  if (smokeProcess.exitCode === null) {
    smokeProcess.kill();
    await smokeExit;
  }
  removeGenerated(smokeRoot);
}

cpSync(APP_DIR, path.join(STAGING_DIR, APP_NAME), { recursive: true });
run('创建 Applications 快捷方式', 'ln', ['-s', '/Applications', path.join(STAGING_DIR, 'Applications')]);
writeFileSync(
  path.join(STAGING_DIR, '安装说明.txt'),
  [
    '将 Tatum.app 拖到 Applications 文件夹，安装完成后从 Launchpad 或 Applications 启动。',
    '首次打开时，如 macOS 提示无法验证开发者，请在 Finder 中按住 Control 点按 Tatum.app，选择“打开”。',
    'Tatum 会自动启动本地服务并打开浏览器。API Key、设置、批量记录和自定义 Skill 保存在 ~/Library/Application Support/Tatum。',
    '首次使用请在右上角设置中填写兼容的图片或视频接口地址、API Key 与模型 ID。应用不预设模型。',
    '关闭 Tatum 应用窗口会退出服务。图片和视频生成需要联网调用模型服务。',
    '',
  ].join('\n'),
  'utf8'
);

const dmgTitle = `Tatum-macos-${ARCH}`;
run('创建 DMG', 'hdiutil', [
  'create',
  '-volname',
  'Tatum',
  '-srcfolder',
  STAGING_DIR,
  '-ov',
  '-format',
  'UDZO',
  DMG_PATH,
]);

console.log(`\n[build:macos] 完成：${DMG_PATH}`);
