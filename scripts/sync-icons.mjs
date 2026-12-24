// 从 Phosphor Icons（MIT 许可）拉取 regular 字重图标并生成 index.html 内联 SVG sprite（保留 #i-* 的 symbol id）
// 用法：node scripts/sync-icons.mjs
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '2.1.1';
const WEIGHT = 'regular';
const MAP = {
  'i-image': 'image',
  'i-video': 'video',
  'i-wand': 'magic-wand',
  'i-download': 'download-simple',
  'i-trash': 'trash',
  'i-copy': 'copy',
  'i-upload': 'upload-simple',
  'i-close': 'x',
  'i-play': 'play',
  'i-refresh': 'arrow-counter-clockwise',
  'i-reset': 'broom',
  'i-edit': 'pencil-simple',
  'i-tag': 'tag',
  'i-history': 'clock-counter-clockwise',
  'i-panel': 'sidebar-simple',
  'i-stack': 'stack',
  'i-spark': 'sparkle',
  'i-check': 'check',
  'i-chevron': 'caret-down',
  'i-folder': 'folder',
  'i-gear': 'gear-six',
  'i-question': 'question',
};

const lines = [
  `<!-- 图标来自 Phosphor Icons v${VERSION}（MIT License，https://phosphoricons.com，${WEIGHT} 字重）。由 scripts/sync-icons.mjs 生成，勿手改 -->`,
  '<svg width="0" height="0" style="position:absolute" aria-hidden="true">',
  '  <defs>',
];
for (const [id, name] of Object.entries(MAP)) {
  const file = WEIGHT === 'regular' ? name : `${name}-${WEIGHT}`;
  const url = `https://unpkg.com/@phosphor-icons/core@${VERSION}/assets/${WEIGHT}/${file}.svg`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch failed ${name}: ${res.status}`);
  const raw = await res.text();
  const match = raw.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
  if (!match) throw new Error(`bad svg: ${name}`);
  const inner = match[1].replace(/<!--[\s\S]*?-->/g, '').replace(/\s*\n\s*/g, '').trim();
  lines.push(`    <symbol id="${id}" viewBox="0 0 256 256" fill="currentColor">${inner}</symbol>`);
}
lines.push('  </defs>', '</svg>');
const sprite = lines.join('\n');
const out = path.join(ROOT, 'public', 'index.html');
const html = await readFile(out, 'utf8');
const re = /<!-- ICONS:START -->[\s\S]*?<!-- ICONS:END -->/;
if (!re.test(html)) throw new Error('index.html 缺少 ICONS:START / ICONS:END 标记');
await writeFile(out, html.replace(re, `<!-- ICONS:START -->\n${sprite}\n<!-- ICONS:END -->`), 'utf8');
console.log(`wrote ${Object.keys(MAP).length} icons -> ${out}`);
