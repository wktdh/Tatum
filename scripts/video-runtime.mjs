// Bundle native video tools beside the SEA executable on both desktop platforms.
import path from 'node:path';
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, existsSync, chmodSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
export function copyVideoRuntime(destination) {
  const ffmpeg = require('ffmpeg-static');
  const ffprobe = require('@ffprobe-installer/ffprobe').path;
  const bin = path.join(destination, 'bin');
  const licenses = path.join(destination, 'licenses', 'ffmpeg');
  mkdirSync(bin, { recursive: true });
  mkdirSync(licenses, { recursive: true });
  for (const [name, source] of [['ffmpeg', ffmpeg], ['ffprobe', ffprobe]]) {
    if (!source || !existsSync(source)) throw new Error(`缺少 ${name} 视频引擎，请重新执行 npm ci`);
    const target = path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
    cpSync(source, target); chmodSync(target, 0o755);
    for (const suffix of ['.LICENSE', '.README']) if (existsSync(source + suffix)) cpSync(source + suffix, path.join(licenses, name + suffix));
  }
  const ffmpegPackage = path.dirname(require.resolve('ffmpeg-static/package.json'));
  const probePackage = path.dirname(require.resolve(`@ffprobe-installer/${process.platform}-${process.arch}/package.json`));
  for (const [prefix, dir] of [['ffmpeg-static', ffmpegPackage], ['ffprobe-installer', probePackage]]) {
    for (const filename of ['LICENSE', 'README.md', 'package.json']) if (existsSync(path.join(dir, filename))) cpSync(path.join(dir, filename), path.join(licenses, `${prefix}-${filename}`));
  }
  writeFileSync(path.join(licenses, 'NOTICE.txt'), [
    'Tatum invokes FFmpeg and FFprobe as separate command-line programs.',
    'The included video tools are GPL builds; their licensing is independent of Tatum.',
    'Upstream FFmpeg: https://ffmpeg.org/ (source: https://ffmpeg.org/download.html)',
    'FFmpeg binary and corresponding build/source information: https://github.com/eugeneware/ffmpeg-static/releases (b6.1.1)',
    'FFprobe binary and build/source information: https://github.com/SavageCore/node-ffprobe-installer and the platform package metadata included here.',
    'Windows FFprobe builds: https://www.gyan.dev/ffmpeg/builds/ (source/build scripts: https://github.com/GyanD/codexffmpeg)',
    'Consult the accompanying licenses and binary READMEs for the applicable terms.',
    '',
  ].join('\n'));
}
