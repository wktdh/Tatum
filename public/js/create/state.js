// 创作页共享状态与业务逻辑（Vue 3 响应式）。
// 由 public/js/app.js 的分阶段迁移而来：业务规则（草稿、生成、继续修改、历史、设置）保持不变，
// 视图改由 CreateApp.vue 及各子组件按 state 渲染，不再手写 innerHTML。

import { reactive, watch, nextTick } from 'vue';
import { fetchConfig, createTask, pollTask, fetchSettings, saveSettings, createSkill, deleteSkill } from '../api.js';
import * as db from '../store.js';
import * as saver from '../saver.js';
import { stamp, extFromMime, downloadUrl, copyText } from '../ui.js';
import { uploadVideoAsset } from '../video/api.js';
import { normalizeVideoResolution } from '../video-models.js';

export async function editVideo(item) {
  if (item.kind !== 'video' || item.frames?.length) return;
  toast('正在导入编辑器…');
  try {
    const response = item.blob ? null : await fetch(item.url);
    if (response && !response.ok) throw new Error('读取视频失败');
    const asset = await uploadVideoAsset(item.blob || await response.blob(), fileNameOf(item));
    window.location.assign(`/video?asset=${asset.id}`);
  } catch (e) { toast(e.message || '导入失败', 'error'); }
}

/* ============================================================
   常量
   ============================================================ */

const RATIO_DIMS = {
  '1:1': [1, 1],
  '4:3': [4, 3],
  '3:4': [3, 4],
  '16:9': [16, 9],
  '9:16': [9, 16],
  '21:9': [21, 9],
  '3:2': [3, 2],
  '2:3': [2, 3],
};

// 各服务商下「预设画幅」对应的实际输出像素（与 lib/media.mjs 保持一致）
const PRESET_PIXELS = {
  base: {
    '1:1': [1024, 1024],
    '4:3': [1152, 864],
    '3:4': [864, 1152],
    '16:9': [1280, 720],
    '9:16': [720, 1280],
    '21:9': [1344, 576],
    '3:2': [1200, 800],
    '2:3': [800, 1200],
  },
  ark: {
    '1:1': [2048, 2048],
    '4:3': [2304, 1728],
    '3:4': [1728, 2304],
    '16:9': [2560, 1440],
    '9:16': [1440, 2560],
    '21:9': [2688, 1152],
    '3:2': [2496, 1664],
    '2:3': [1664, 2496],
  },
  openai: {
    '1:1': [1024, 1024],
    '4:3': [1536, 1024],
    '3:2': [1536, 1024],
    '16:9': [1536, 1024],
    '21:9': [1536, 1024],
    '3:4': [1024, 1536],
    '2:3': [1024, 1536],
    '9:16': [1024, 1536],
  },
};

export const SIZE_MIN = 64;
export const SIZE_MAX = 4096;
const DEFAULT_CUSTOM_SIZE = { width: 1024, height: 1024 };

export const RATIO_SETS = {
  text2image: ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9', 'custom'],
  image2image: ['source', '1:1', '4:3', '3:4', '16:9', '9:16', '21:9', 'custom'],
  image2video: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  text2video: ['16:9', '9:16', '1:1', '4:3', '3:4'],
};

// 各模式首次进入时的默认画幅：图生图默认「原图尺寸 · 跟随参考图」
const DEFAULT_RATIOS = {
  text2image: '1:1',
  image2image: 'source',
  image2video: '16:9',
  text2video: '16:9',
};

export const CHIPS = {
  text2image: ['电影感光效', '胶片颗粒', '浅景深', '柔和自然光', '赛博霓虹', '极简构图', '高细节质感', '超广角'],
  image2image: ['改成水彩风格', '提升清晰度', '换成夜景', '添加体积光', '统一为电影色调', '去除杂物'],
  image2video: ['镜头缓慢推近', '环绕运镜', '镜头拉远', '轻微横移', '光影流动', '风吹动发丝'],
  text2video: ['电影感镜头', '镜头缓慢推近', '环绕运镜', '镜头拉远', '光影流动', '慢动作', '航拍视角', '延时摄影'],
};

// 「继续修改」的快捷短语：都围绕「只改一处」的修饰语
export const REFINE_CHIPS = ['其余保持不变', '只改颜色', '去掉多余元素', '换成简洁背景', '光线更柔和', '细节更清晰'];

export const MODE_INFO = {
  text2image: { title: '文生图', verb: '生成' },
  image2image: { title: '图生图', verb: '生成' },
  image2video: { title: '图生视频', verb: '生成' },
  text2video: { title: '文生视频', verb: '生成' },
};

export const RATIO_LABELS = {
  source: '原图尺寸 · 跟随参考图',
  custom: '自定义尺寸',
  '1:1': '1:1 · 正方形',
  '4:3': '4:3 · 横版',
  '3:4': '3:4 · 竖版',
  '16:9': '16:9 · 宽屏',
  '9:16': '9:16 · 竖屏',
  '21:9': '21:9 · 超宽',
  '3:2': '3:2 · 横版',
  '2:3': '2:3 · 竖版',
};

// 与服务端 lib/styles.mjs 对齐的兜底列表：拿到 /api/config 后会被覆盖
const STYLE_FALLBACK = [
  { id: 'none', label: '保持原样' },
  { id: 'watercolor', label: '水彩' },
  { id: 'anime', label: '日系动漫' },
  { id: 'oil', label: '油画' },
  { id: 'ink', label: '水墨' },
  { id: 'film', label: '胶片摄影' },
  { id: 'cyberpunk', label: '赛博朋克' },
  { id: 'render3d', label: '3D 渲染' },
  { id: 'lineart', label: '极简线描' },
  { id: 'pixel', label: '像素风' },
];

const PROVIDER_SHORT = { mock: '模拟模式', ark: '方舟兼容接口', openai: 'OpenAI 兼容图片' };
const SETTINGS_MODELS = {
  image: { pid: 'openai', field: 'imageModel' },
  video: { pid: 'ark', field: 'videoModel' },
};

/* ============================================================
   响应式状态
   ============================================================ */

export const state = reactive({
  mode: 'text2image',
  config: null,
  configError: false,
  prompt: '',
  negative: '',
  ratio: DEFAULT_RATIOS.text2image,
  ratios: { ...DEFAULT_RATIOS }, // 每个模式各自记住最近一次画幅选择
  customSize: null, // 自定义尺寸 { width, height }；null = 尚未填写过
  style: 'none',
  styles: STYLE_FALLBACK,
  skill: '',
  skillStyle: '',
  skills: [], // 由 /api/config 提供：本地 skills/ 目录加载的提示词 Skill
  count: 1,
  seed: '',
  strength: 0.65,
  resolution: '720p',
  duration: 5,
  refImages: [],
  refDims: [], // 与 refImages 一一对应的原图尺寸
  perRef: false,
  maxRef: 10,
  firstFrame: '',
  sizeInput: { width: '', height: '' }, // 宽高输入框的文本值
  busy: false,
  progress: 0, // 顶部生成按钮上的进度条
  results: [],
  placeholders: [], // 生成中的占位卡 { id, w, h, pct }
  saveDirName: '',
  saveDirPath: '',
  focusPromptNonce: 0, // 演示文案填入后让输入框获得焦点
  toast: { show: false, text: '', type: '' },
  rail: { items: [], open: false, hidden: false },
  lightbox: { open: false, item: null, source: 'session' },
  refine: { open: false, base: null, count: 1, strength: 0.35, prompt: '' },
  skillSave: { open: false, saving: false, name: '', description: '', error: '' }, // 存为自定义 Skill 弹窗
  skillDelete: { open: false, deleting: false, target: null, error: '' }, // 删除自定义 Skill 确认弹窗
  settings: {
    open: false,
    loading: false,
    error: null,
    data: null,
    tab: 'image',
    saving: false,
    picking: false,
    form: {
      image: { ...emptySettingsForm(), quality: 'high' },
      video: { ...emptySettingsForm(), resolution: '720p' },
    },
  },
});

function emptySettingsForm() {
  return {
    pid: '',
    apiKey: '',
    baseUrl: '',
    configured: false,
    hint: '',
    model: '',
    defaultBaseUrl: '',
  };
}

let toastTimer = null;

export function toast(message, type = 'info') {
  state.toast.text = message;
  state.toast.type = type === 'error' ? 'error' : type === 'ok' ? 'ok' : '';
  state.toast.show = true;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => {
      state.toast.show = false;
    },
    type === 'error' ? 4600 : 2600
  );
}

/* ============================================================
   表单草稿

   首页不再自动恢复或保存表单草稿。此前的草稿会在启动时清除，避免
   刷新/HMR 后用旧参数和参考图覆盖用户正在编辑的内容。
   ============================================================ */

const DRAFT_KEY = 'form-draft';
const DRAFT_VERSION = 1;
const DRAFT_DEBOUNCE = 450;

const draft = {
  ready: false,
  loaded: false,
  meaningful: false,
  timer: null,
  lastJson: '',
  paused: false,
};

function parseSizeValue(width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  if (w < SIZE_MIN || w > SIZE_MAX || h < SIZE_MIN || h > SIZE_MAX) return null;
  return { width: w, height: h };
}

export function setRatio(value) {
  const set = RATIO_SETS[state.mode];
  const next = set.includes(value) ? value : set[0];
  state.ratio = next;
  state.ratios[state.mode] = next;
}

function draftPayload() {
  return {
    v: DRAFT_VERSION,
    mode: state.mode,
    prompt: state.prompt,
    negative: state.negative,
    ratio: state.ratio,
    ratios: { ...state.ratios },
    customSize: state.customSize ? { ...state.customSize } : null,
    style: state.style,
    skill: state.skill,
    skillStyle: state.skillStyle,
    count: state.count,
    seed: state.seed,
    strength: state.strength,
    resolution: state.resolution,
    duration: state.duration,
    perRef: state.perRef,
    refImages: state.refImages.slice(),
    refDims: state.refImages.map((_, i) => state.refDims[i] || null),
    firstFrame: state.firstFrame,
  };
}

function scheduleDraftSave() {
  // 草稿持久化已关闭，保留函数名以兼容现有 watch 调用。
}

async function saveDraft() {
  // 草稿持久化已关闭。
}

async function restoreDraft() {
  try {
    // 清理旧版本遗留的表单草稿，但保留历史作品、模型配置和保存路径。
    await db.delPref(DRAFT_KEY);
  } catch {
    // IndexedDB 不可用时静默继续，页面仍可正常使用。
  }
  draft.loaded = false;
  draft.meaningful = false;
  draft.lastJson = '';
  draft.ready = true;
}

function applyStoredDraft(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  let d;
  try {
    d = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!d || typeof d !== 'object' || d.v !== DRAFT_VERSION) return false;

  if (['text2image', 'image2image', 'image2video', 'text2video'].includes(d.mode)) state.mode = d.mode;
  if (typeof d.prompt === 'string') state.prompt = d.prompt.slice(0, 2000);
  if (typeof d.negative === 'string') state.negative = d.negative.slice(0, 2000);
  state.customSize = parseSizeValue(d.customSize?.width, d.customSize?.height);
  if (d.ratios && typeof d.ratios === 'object') {
    for (const m of ['text2image', 'image2image', 'image2video', 'text2video']) {
      const v = d.ratios[m];
      if (typeof v === 'string' && RATIO_SETS[m].includes(v)) state.ratios[m] = v;
    }
  }
  const wantedRatio =
    typeof d.ratio === 'string' && RATIO_SETS[state.mode].includes(d.ratio) ? d.ratio : state.ratios[state.mode];
  setRatio(wantedRatio);

  if (typeof d.style === 'string' && state.styles.some((s) => s.id === d.style)) state.style = d.style;
  // Skill 列表要等 loadConfig() 才拿到，这里先保留，加载配置后再校验/清空
  if (typeof d.skill === 'string') state.skill = d.skill.trim().toLowerCase().slice(0, 64);
  if (typeof d.skillStyle === 'string') state.skillStyle = d.skillStyle.slice(0, 500);
  if (Number.isFinite(Number(d.count))) state.count = Math.max(1, Math.min(10, Math.round(Number(d.count))));
  if (typeof d.seed === 'string' || typeof d.seed === 'number')
    state.seed = String(d.seed).replace(/[^\d]/g, '').slice(0, 10);
  if (Number.isFinite(Number(d.strength))) state.strength = Math.max(0.2, Math.min(0.95, Number(d.strength)));
  if (['480p', '720p', '1080p', '4k'].includes(d.resolution)) state.resolution = d.resolution;
  const draftDuration = Math.round(Number(d.duration));
  if (Number.isFinite(draftDuration) && draftDuration >= 1 && draftDuration <= 60) state.duration = draftDuration;

  const refs = Array.isArray(d.refImages)
    ? d.refImages.filter((src) => typeof src === 'string' && src.startsWith('data:image/')).slice(0, state.maxRef)
    : [];
  state.refImages = refs;
  state.refDims = refs.map((_, i) => {
    const size = Array.isArray(d.refDims) ? d.refDims[i] : null;
    const width = Math.round(Number(size?.width) || 0);
    const height = Math.round(Number(size?.height) || 0);
    return width > 0 && height > 0 && width <= 12000 && height <= 12000 ? { width, height } : null;
  });
  state.perRef = Boolean(d.perRef) && refs.length > 1;
  state.firstFrame = typeof d.firstFrame === 'string' && d.firstFrame.startsWith('data:image/') ? d.firstFrame : '';

  draft.loaded = true;
  draft.lastJson = raw;
  draft.meaningful = Boolean(state.prompt.trim() || state.refImages.length || state.firstFrame);
  return true;
}

/** 重置全部参数：所有可被用户修改的表单项恢复默认（含模式、画幅、尺寸），并清空草稿 */
export async function resetParams() {
  state.mode = 'text2image';
  state.ratios = { ...DEFAULT_RATIOS };
  setRatio(DEFAULT_RATIOS.text2image);
  state.customSize = null;
  state.prompt = '';
  state.negative = '';
  state.style = 'none';
  state.skill = '';
  state.skillStyle = '';
  state.count = 1;
  state.seed = '';
  state.strength = 0.65;
  state.resolution = normalizeResolution(state.config?.video?.defaultResolution || '720p');
  state.duration = clampDuration(state.config?.video?.duration?.default ?? 5);
  state.refImages = [];
  state.refDims = [];
  state.perRef = false;
  state.firstFrame = '';

  draft.paused = true;
  clearTimeout(draft.timer);
  draft.timer = null;
  draft.loaded = false;
  draft.meaningful = false;
  draft.lastJson = '';
  await nextTick();
  syncSizeInputs();
  draft.paused = false;
  try {
    await db.delPref(DRAFT_KEY);
  } catch {
    // 忽略存储异常
  }
}

/* ============================================================
   表单派生值与尺寸逻辑
   ============================================================ */

export function activeProviderId() {
  return state.config?.image?.provider || state.config?.activeProvider || 'mock';
}

/** 当前画幅对应的「默认尺寸」 */
export function sizeDefaults() {
  if (state.ratio === 'source') {
    const first = state.refDims.find(Boolean);
    return first ? [first.width, first.height] : [DEFAULT_CUSTOM_SIZE.width, DEFAULT_CUSTOM_SIZE.height];
  }
  if (state.ratio === 'custom') return [DEFAULT_CUSTOM_SIZE.width, DEFAULT_CUSTOM_SIZE.height];
  const pid = activeProviderId();
  const table = pid === 'openai' ? PRESET_PIXELS.openai : pid === 'ark' ? PRESET_PIXELS.ark : PRESET_PIXELS.base;
  return table[state.ratio] || [DEFAULT_CUSTOM_SIZE.width, DEFAULT_CUSTOM_SIZE.height];
}

export function displayedSize() {
  if (state.ratio === 'custom') {
    const c = state.customSize || DEFAULT_CUSTOM_SIZE;
    return [c.width, c.height];
  }
  return sizeDefaults();
}

function nearestOpenAIDims([w, h]) {
  const target = (Number(w) || 1) / (Number(h) || 1);
  const options = [
    [1024, 1024],
    [1536, 1024],
    [1024, 1536],
  ];
  let best = options[0];
  let bestDiff = Infinity;
  for (const opt of options) {
    const diff = Math.abs(Math.log(target / (opt[0] / opt[1])));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = opt;
    }
  }
  return best;
}

function fitArkDims([w, h]) {
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  let scale = 1;
  if (short * scale < 512) scale = 512 / short;
  if (long * scale > 4096) scale = 4096 / long;
  const snap = (v) => Math.max(8, Math.round((v * scale) / 8) * 8);
  return [snap(w), snap(h)];
}

function capMockDims([w, h]) {
  const scale = Math.min(1, 8192 / Math.max(w, h));
  return [Math.max(16, Math.round(w * scale)), Math.max(16, Math.round(h * scale))];
}

export function isSizeLocked() {
  return state.mode === 'image2image' && state.perRef && state.ratio === 'source';
}

export function ratioAspect() {
  const d = RATIO_DIMS[state.ratio];
  return d ? d[0] / d[1] : null;
}

export function ratioNote() {
  if (state.mode === 'text2image' || state.ratio !== 'source') return '影响构图与成品尺寸';
  const dims = state.refDims.filter(Boolean);
  if (!state.refImages.length) return '上传参考图后自动跟随原图';
  if (!dims.length) return '正在读取原图尺寸…';
  if (state.perRef && state.refImages.length > 1) return `每张按各自原尺寸输出 · 共 ${state.refImages.length} 张`;
  const first = state.refDims[0] || dims[0];
  const base = `${first.width} × ${first.height}`;
  if (state.refImages.length === 1) return base;
  const same = state.refDims
    .filter(Boolean)
    .every((d) => Math.abs(d.width / d.height - first.width / first.height) < 0.005);
  return same ? `跟随参考图 · ${base}` : `跟随第 1 张 · ${base}（其余比例不同）`;
}

export function sizeNote() {
  if (state.mode === 'image2image' && state.perRef && state.ratio === 'source') return '逐张处理：每张按各自原图尺寸输出';
  const dims = displayedSize();
  const pid = activeProviderId();
  if (pid === 'openai') {
    const near = nearestOpenAIDims(dims);
    if (near[0] === dims[0] && near[1] === dims[1]) return `输出 ${dims[0]}×${dims[1]}（模型原生档位）`;
    return `按 ${dims[0]}×${dims[1]} 输出（模型档位生成后自动缩放）`;
  }
  if (pid === 'ark') {
    const fitted = fitArkDims(dims);
    if (fitted[0] !== dims[0] || fitted[1] !== dims[1]) {
      return `按 ${dims[0]}×${dims[1]} 输出（模型以 ${fitted[0]}×${fitted[1]} 生成后自动缩放）`;
    }
    return '方舟按此尺寸输出（单边 512–4096）';
  }
  const capped = capMockDims(dims);
  if (capped[0] !== dims[0] || capped[1] !== dims[1]) return `长边超 8192，将缩为 ${capped[0]}×${capped[1]}`;
  if (state.mode === 'image2image' && state.ratio === 'source') {
    return state.refDims.find(Boolean) ? '跟随参考图原始像素' : '上传参考图后自动跟随原图';
  }
  return '实际输出即此尺寸';
}

export function perRefHint() {
  if (state.mode === 'image2image') {
    return '勾选后将参考每张图片生成独立的新图片，如不勾选，多张参考图会融合生成为一张新图片。';
  }
  if (state.refImages.length > 1) {
    return `每张参考图各生成一张（共 ${state.refImages.length} 张）；画幅选「原图尺寸」时，各自按自己的原尺寸输出`;
  }
  return '上传 2 张以上参考图后可开启：每张各出一张，互不干扰';
}

export function countNote() {
  if (state.mode === 'image2image' && state.perRef) return `按参考图数量输出（${state.refImages.length} 张）`;
  return '单次最多 10 张';
}

export function refCanToggle() {
  return state.refImages.length > 1 || state.perRef;
}

/** 视频类模式：图生视频 / 文生视频（共用视频服务商与时长、分辨率参数） */
export function isVideoMode(mode = state.mode) {
  return mode === 'image2video' || mode === 'text2video';
}

export function seedSupported() {
  const supports = isVideoMode() ? state.config?.video?.supports : state.config?.image?.supports;
  return supports?.seed !== false;
}

export function seedHintText() {
  return seedSupported() ? '同种子可复现' : '当前模型不支持固定种子，仅作记录';
}

export function seedTipText() {
  const base =
    '随机种子用于控制生成的随机性：留空时每次随机出图，并在作品详情里记录本次种子；在支持种子的模型下，填入相同数字可以尽量复现同一张图，适合做提示词对照实验，不能用于局部微调。';
  return seedSupported() ? base : `${base}当前图片模型不支持固定种子，这里的数字仅作记录，填入相同数字也不会复现画面。`;
}

export function durationRange() {
  const d = state.config?.video?.duration;
  const min = Math.max(1, Math.round(Number(d?.min) || 4));
  const max = Math.max(min, Math.round(Number(d?.max) || 15));
  return { min, max };
}

export function clampDuration(value) {
  const { min, max } = durationRange();
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return Math.max(min, Math.min(max, 5));
  return Math.max(min, Math.min(max, n));
}

/** 当前视频模型支持的分辨率档位（/api/config 的 video.resolutions）；配置未加载时回退 480p/720p/1080p */
export function videoResolutions() {
  const list = state.config?.video?.resolutions;
  if (Array.isArray(list) && list.length) return list;
  return ['480p', '720p', '1080p'];
}

/** 归整分辨率：不在当前模型支持档位内时回退 720p（或首个可用档位） */
export function normalizeResolution(value) {
  const list = videoResolutions();
  const v = String(value || '').toLowerCase();
  if (list.includes(v)) return v;
  return list.includes('720p') ? '720p' : list[0];
}

export function strengthFill() {
  return `${Math.round(((state.strength - 0.2) / 0.75) * 100)}%`;
}

export function refineStrengthFill() {
  return `${Math.round(((state.refine.strength - 0.1) / 0.8) * 100)}%`;
}

export function promptLabel() {
  if (state.mode === 'text2image') return '画面描述';
  if (state.mode === 'image2image') return '修改描述';
  if (state.mode === 'text2video') return '视频描述';
  return '运镜描述';
}

export function promptPlaceholder() {
  if (state.mode === 'text2image') return '描述你想要的画面：主体、环境、光线、镜头、质感…';
  if (state.mode === 'image2image') return '描述希望如何修改这张图，例如：改成水彩风格，保留构图';
  if (state.mode === 'text2video') return '描述视频的画面与运动，例如：清晨的海面，镜头缓慢推近，浪花轻轻翻涌，电影感光影';
  return '描述镜头如何运动，例如：镜头缓慢推近，光影在墙面流动';
}

export function generateLabel() {
  if (state.busy) return '生成中…';
  return `开始${MODE_INFO[state.mode].verb}${isVideoMode() ? '视频' : '图片'}`;
}

export function durationPresets() {
  const { min, max } = durationRange();
  return [5, 10, 30].filter((d) => d >= min).map((d) => ({ value: d, disabled: d > max }));
}

export function modeDisabled(mode) {
  return isVideoMode(mode) && Boolean(state.config) && !state.config.supports?.video;
}

/* ============================================================
   尺寸 / 时长输入交互
   ============================================================ */

export function syncSizeInputs() {
  const [w, h] = displayedSize();
  state.sizeInput.width = String(w);
  state.sizeInput.height = String(h);
}

/** 读取宽高输入框；输入合法时切到自定义尺寸，失焦时收敛越界值并按比例/默认值补齐另一格 */
export function commitSizeInputs(clamp) {
  const rawW = String(state.sizeInput.width ?? '').trim();
  const rawH = String(state.sizeInput.height ?? '').trim();
  const nw = Number(rawW);
  const nh = Number(rawH);
  const okW = rawW !== '' && Number.isFinite(nw) && nw > 0;
  const okH = rawH !== '' && Number.isFinite(nh) && nh > 0;

  if (!okW && !okH) {
    if (clamp) syncSizeInputs();
    return;
  }
  if (!clamp && (!okW || !okH)) return;

  let w;
  let h;
  if (okW && okH) {
    w = Math.round(nw);
    h = Math.round(nh);
  } else {
    const [dw, dh] = sizeDefaults();
    const [curW, curH] = displayedSize();
    const aspect = ratioAspect();
    if (okW) {
      w = Math.round(nw);
      h = aspect ? Math.round(w / aspect) : curH;
    } else {
      h = Math.round(nh);
      w = aspect ? Math.round(h * aspect) : curW;
    }
    if (state.ratio !== 'custom' && w === dw && h === dh) {
      if (clamp) syncSizeInputs();
      return;
    }
  }
  if (!clamp && (w < SIZE_MIN || w > SIZE_MAX || h < SIZE_MIN || h > SIZE_MAX)) return;
  w = Math.max(SIZE_MIN, Math.min(SIZE_MAX, w));
  h = Math.max(SIZE_MIN, Math.min(SIZE_MAX, h));

  state.customSize = { width: w, height: h };
  if (state.ratio !== 'custom') setRatio('custom');
  if (clamp) {
    state.sizeInput.width = String(w);
    state.sizeInput.height = String(h);
  }
}

export function onSizeInput(field, e) {
  state.sizeInput[field] = e.target.value;
  commitSizeInputs(false);
}

export function onSizeChange(field, e) {
  state.sizeInput[field] = e.target.value;
  commitSizeInputs(true);
}

export function onDurationInput(e) {
  const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
  if (e.target.value !== digits) e.target.value = digits;
  if (digits) {
    const n = Math.round(Number(digits));
    if (n > 0) state.duration = n;
  }
}

export function commitDurationInput() {
  const raw = String(state.duration ?? '').replace(/[^\d]/g, '');
  let n = Math.round(Number(raw));
  if (!raw || !Number.isFinite(n) || n <= 0) n = 5;
  state.duration = clampDuration(n);
}

export function onDurationChange(e) {
  const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
  let n = Math.round(Number(digits));
  if (!digits || !Number.isFinite(n) || n <= 0) n = state.duration;
  state.duration = clampDuration(n);
  e.target.value = String(state.duration);
}

export function onSeedInput(e) {
  const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 10);
  state.seed = cleaned;
  if (e.target.value !== cleaned) e.target.value = cleaned;
}

export function onRatioChange(value) {
  if (!RATIO_SETS[state.mode].includes(value)) return;
  if (value === 'custom' && !state.customSize) {
    const [w, h] = displayedSize();
    state.customSize = { width: w, height: h };
  }
  setRatio(value);
  syncSizeInputs();
}

export function onStyleChange(value) {
  if (state.styles.some((s) => s.id === value)) state.style = value;
}

/** 选中自定义 Skill 时自动带入保存的描述与参数（不覆盖已经填写的描述） */
function applyCustomSkillPreset(skill) {
  const p = skill?.preset || {};
  const label = skill?.label || skill?.name || skill?.id || '';
  if (p.style && state.styles.some((s) => s.id === p.style)) state.style = p.style;
  if (typeof p.skillStyle === 'string') state.skillStyle = p.skillStyle.slice(0, 500);
  if (typeof p.negativePrompt === 'string' && p.negativePrompt) state.negative = p.negativePrompt.slice(0, 1000);
  if (p.ratio && p.ratio !== 'custom' && !isVideoMode()) {
    const allowed = RATIO_SETS[state.mode];
    if (allowed.includes(p.ratio)) setRatio(p.ratio);
  }
  if (!state.prompt.trim() && p.prompt) {
    state.prompt = p.prompt;
    toast(`已套用 Skill「${label}」的描述与参数`, 'ok');
  } else {
    toast(`已套用 Skill「${label}」的画风参数（保留你当前的描述）`, 'ok');
  }
}

export function onSkillChange(value) {
  const next = String(value || '').trim().toLowerCase();
  state.skill = state.skills.some((s) => s.id === next) ? next : '';
  const skill = state.skills.find((s) => s.id === state.skill);
  if (skill?.custom && skill.preset) applyCustomSkillPreset(skill);
}

/** 把 Skill 里保存的描述原文填回描述框 */
export function fillSkillPrompt() {
  const skill = state.skills.find((s) => s.id === state.skill);
  const text = skill?.preset?.prompt || '';
  if (!text) return;
  state.prompt = text;
  state.focusPromptNonce += 1;
  toast(`已填入 Skill「${skill.label || skill.id}」的描述`, 'ok');
}

/** 打开「存为 Skill」弹窗：需要先有描述；名称/简介每次重新填写 */
export function openSkillSave() {
  if (!state.prompt.trim()) {
    toast('请先填写描述，再存为 Skill', 'error');
    return;
  }
  state.skillSave.open = true;
  state.skillSave.saving = false;
  state.skillSave.name = '';
  state.skillSave.description = '';
  state.skillSave.error = '';
}

export function closeSkillSave() {
  if (state.skillSave.saving) return;
  state.skillSave.open = false;
  state.skillSave.error = '';
}

export async function saveSkill() {
  if (state.skillSave.saving) return;
  const name = state.skillSave.name.trim();
  if (!name) {
    state.skillSave.error = '请填写 Skill 名称';
    return;
  }
  if (
    state.skills.some(
      (s) => String(s.label || s.name || '').trim().toLowerCase() === name.toLowerCase()
    )
  ) {
    state.skillSave.error = '已有同名 Skill，请换个名字';
    return;
  }
  const active = state.skills.find((s) => s.id === state.skill);
  const payload = {
    name,
    description: state.skillSave.description.trim(),
    prompt: state.prompt.trim(),
    negativePrompt: state.negative.trim(),
    style: state.style,
    skillStyle: state.skillStyle.trim(),
    ratio: state.ratio,
    baseSkill: active && !active.custom ? active.id : '',
  };
  state.skillSave.saving = true;
  state.skillSave.error = '';
  try {
    const res = await createSkill(payload);
    if (Array.isArray(res.skills)) state.skills = res.skills;
    state.skillSave.open = false;
    const created = res.skill || state.skills.find((s) => s.id === res.skill?.id);
    if (created?.id) {
      state.skill = created.id;
      toast(`已保存 Skill「${created.label || name}」，下次在「提示词 Skill」里直接选择`, 'ok');
    } else {
      toast(`已保存 Skill「${name}」`, 'ok');
    }
  } catch (err) {
    state.skillSave.error = err?.message || '保存 Skill 失败';
  } finally {
    state.skillSave.saving = false;
  }
}

/** 打开「删除 Skill」确认弹窗：只允许删除当前选中的自定义 Skill，内置 Skill 不可删 */
export function openSkillDelete() {
  const skill = state.skills.find((s) => s.id === state.skill);
  if (!skill) {
    toast('请先在「提示词 Skill」中选中要删除的自定义 Skill', 'error');
    return;
  }
  if (!skill.custom) {
    toast(`「${skill.label || skill.name}」是内置 Skill，不能删除`, 'error');
    return;
  }
  state.skillDelete.target = {
    id: skill.id,
    label: skill.label || skill.name || skill.id,
    description: skill.description || '',
  };
  state.skillDelete.open = true;
  state.skillDelete.deleting = false;
  state.skillDelete.error = '';
}

export function closeSkillDelete() {
  if (state.skillDelete.deleting) return;
  state.skillDelete.open = false;
  state.skillDelete.error = '';
}

export async function confirmSkillDelete() {
  if (state.skillDelete.deleting) return;
  const target = state.skillDelete.target;
  if (!target?.id) {
    state.skillDelete.open = false;
    return;
  }
  state.skillDelete.deleting = true;
  state.skillDelete.error = '';
  try {
    const res = await deleteSkill(target.id);
    if (Array.isArray(res.skills)) state.skills = res.skills;
    if (state.skill === target.id) state.skill = '';
    state.skillDelete.open = false;
    state.skillDelete.target = null;
    toast(`已删除 Skill「${target.label}」`, 'ok');
  } catch (err) {
    state.skillDelete.error = err?.message || '删除 Skill 失败';
  } finally {
    state.skillDelete.deleting = false;
  }
}

export function onPerRefChange(e) {
  state.perRef = e.target.checked;
  if (state.perRef) setRatio('source');
}

export function selectMode(mode) {
  if (modeDisabled(mode) || state.mode === mode) return;
  state.ratios[state.mode] = state.ratio;
  state.mode = mode;
  setRatio(state.ratios[state.mode]);
  syncSizeInputs();
}

export function appendPromptText(text) {
  state.prompt = state.prompt ? `${state.prompt}，${text}` : text;
  state.focusPromptNonce += 1;
}

export function applyDemo(text) {
  state.prompt = text;
  state.focusPromptNonce += 1;
}

export function onResetClick() {
  resetParams().then(() => toast('已重置全部参数', 'ok'));
}

/* ============================================================
   参考图 / 首帧图上传
   ============================================================ */

const MAX_SIDE = 1536;

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

async function prepareImage(file, preserveOriginal = false) {
  if (!file.type.startsWith('image/')) throw new Error('请上传图片文件');
  if (file.size > 25 * 1024 * 1024) throw new Error('图片超过 25MB，请先压缩');
  // 保留原始 PNG/WebP 字节，让服务端可以恢复原尺寸和完整 alpha。
  if (preserveOriginal && ['image/png', 'image/webp'].includes(file.type)) {
    return { dataUrl: await readImageFile(file) };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;
    bitmap.close?.();
    const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    return { dataUrl: canvas.toDataURL(mime, 0.92), width: w, height: h, originalWidth, originalHeight };
  } catch {
    return {
      dataUrl: await readImageFile(file),
    };
  }
}

function measureDataUrl(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function hydrateRefDims() {
  for (let i = 0; i < state.refImages.length; i++) {
    if (!state.refDims[i]) {
      const dims = await measureDataUrl(state.refImages[i]);
      if (dims) state.refDims[i] = dims;
    }
  }
}

export async function addFiles(kind, files) {
  try {
    if (kind === 'frame') {
      const prepared = await prepareImage(files[0]);
      state.firstFrame = prepared.dataUrl;
    } else {
      const room = state.maxRef - state.refImages.length;
      if (room <= 0) {
        toast(`参考图最多 ${state.maxRef} 张`, 'error');
        return;
      }
      const picked = Array.from(files).slice(0, room);
      for (const file of picked) {
        const prepared = await prepareImage(file, true);
        const dims =
          prepared.originalWidth && prepared.originalHeight
            ? { width: prepared.originalWidth, height: prepared.originalHeight }
            : prepared.width && prepared.height
              ? { width: prepared.width, height: prepared.height }
              : await measureDataUrl(prepared.dataUrl);
        state.refImages.push(prepared.dataUrl);
        state.refDims.push(dims || { width: 1, height: 1 });
      }
      if (files.length > room) toast(`参考图最多 ${state.maxRef} 张，已忽略多余的 ${files.length - room} 张`);
    }
  } catch (err) {
    toast(err.message || '图片处理失败', 'error');
  }
}

export function removeRef(index) {
  state.refImages.splice(index, 1);
  state.refDims.splice(index, 1);
  if (state.refImages.length < 2 && state.perRef) state.perRef = false;
}

export function removeFrame() {
  state.firstFrame = '';
}

/* ============================================================
   配置加载
   ============================================================ */

export async function loadConfig() {
  try {
    const config = await fetchConfig();
    const previousVideo = state.config?.video;
    const prevDurationRange = previousVideo?.duration || null;
    state.config = config;
    state.configError = false;

    const nextDurationRange = config.video?.duration || null;
    const durationRangeChanged =
      Number(prevDurationRange?.min) !== Number(nextDurationRange?.min) ||
      Number(prevDurationRange?.max) !== Number(nextDurationRange?.max);

    const clamped = clampDuration(state.duration);
    if (clamped !== state.duration) state.duration = clamped;
    if (durationRangeChanged) {
      // 范围变化后快捷按钮与输入框由模板响应式更新，这里只需确保值合法
      state.duration = clampDuration(state.duration);
    }
    // 模型或默认质量变化时应用新设置，其他配置刷新保留单次任务的分辨率选择。
    const videoDefaultChanged = !previousVideo ||
      previousVideo.model !== config.video?.model ||
      previousVideo.defaultResolution !== config.video?.defaultResolution;
    state.resolution = normalizeResolution(videoDefaultChanged ? config.video?.defaultResolution : state.resolution);

    const cap = Math.max(1, Number(config.maxRefImages) || 10);
    if (cap !== state.maxRef) {
      state.maxRef = cap;
      if (state.refImages.length > cap) {
        state.refImages = state.refImages.slice(0, cap);
        state.refDims = state.refDims.slice(0, cap);
        if (state.refImages.length < 2) state.perRef = false;
      }
    }

    if (Array.isArray(config.styles) && config.styles.length) {
      state.styles = config.styles;
      if (!state.styles.some((s) => s.id === state.style)) state.style = 'none';
    }
    if (Array.isArray(config.skills)) {
      state.skills = config.skills;
      if (state.skill && !state.skills.some((s) => s.id === state.skill)) {
        state.skill = '';
        state.skillStyle = '';
      }
    }
    syncSizeInputs();
    return config;
  } catch (err) {
    state.configError = true;
    toast(err.message || '无法获取服务配置', 'error');
    throw err;
  }
}

/* ============================================================
   生成流程
   ============================================================ */

function ratioDims(params) {
  if (params?.size?.width && params?.size?.height) return [params.size.width, params.size.height];
  if (params?.ratio === 'custom') {
    const c = state.customSize || DEFAULT_CUSTOM_SIZE;
    return [c.width, c.height];
  }
  if (params?.ratio === 'source') {
    const first = state.refDims.find(Boolean);
    return first ? [first.width, first.height] : [1, 1];
  }
  return RATIO_DIMS[params?.ratio] || [1, 1];
}

export function buildParams() {
  const custom = state.ratio === 'custom' && state.customSize ? { ...state.customSize } : null;
  const base = {
    prompt: state.prompt.trim(),
    ratio: state.ratio,
    seed: state.seed,
    ...(custom ? { size: custom } : {}),
  };
  if (state.mode === 'text2image') {
    return {
      ...base,
      negativePrompt: state.negative.trim(),
      count: state.count,
      style: state.style,
      skill: state.skill,
      skillStyle: state.skillStyle.trim(),
    };
  }
  if (state.mode === 'image2image') {
    return {
      ...base,
      negativePrompt: state.negative.trim(),
      count: state.perRef ? Math.max(1, state.refImages.length) : state.count,
      style: state.style,
      skill: state.skill,
      skillStyle: state.skillStyle.trim(),
      refImages: state.refImages.slice(),
      // 转为普通对象：reactive 代理无法被 IndexedDB 的结构化克隆写入历史记录
      refSizes: state.refImages.map((_, i) => {
        const d = state.refDims[i];
        return d && d.width && d.height ? { width: Math.round(d.width), height: Math.round(d.height) } : null;
      }),
      perRef: state.perRef,
      strength: state.strength,
    };
  }
  if (state.mode === 'text2video') {
    return {
      ...base,
      resolution: normalizeResolution(state.resolution),
      duration: clampDuration(state.duration),
      count: 1,
    };
  }
  return {
    ...base,
    resolution: normalizeResolution(state.resolution),
    duration: clampDuration(state.duration),
    firstFrame: state.firstFrame,
    count: 1,
  };
}

export function validate() {
  if (state.mode === 'image2image' && !state.refImages.length) return '请先上传参考图';
  if (state.mode === 'image2image' && !state.prompt.trim()) return '请填写修改描述';
  if (state.mode === 'text2image' && !state.prompt.trim()) return '请填写画面描述';
  if (state.mode === 'text2video' && !state.prompt.trim()) return '请填写视频描述';
  if (state.mode === 'image2video' && !state.prompt.trim() && !state.firstFrame)
    return '请填写运镜描述或上传首帧图';
  if (isVideoMode()) {
    const { min, max } = durationRange();
    const dur = Math.round(Number(state.duration));
    if (!Number.isFinite(dur) || dur < min || dur > max) return `视频时长需为 ${min}–${max} 秒之间的整数`;
  }
  if (state.busy) return '正在生成中，请稍候';
  return null;
}

function addPlaceholder(size) {
  const [w, h] = size || ratioDims({ ratio: state.ratio, size: state.ratio === 'custom' ? state.customSize : null });
  const id = `ph_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  state.placeholders.push({ id, w, h, pct: 0 });
  return id;
}

function addPlaceholders(count, size) {
  return Array.from({ length: Math.max(1, Number(count) || 1) }, () => addPlaceholder(size));
}

function updatePlaceholder(id, info) {
  const ph = state.placeholders.find((p) => p.id === id);
  const progress = Math.max(0, Math.min(100, Number(info.progress) || 0));
  if (ph) ph.pct = progress;
  state.progress = progress;
}

function removePlaceholder(id) {
  const i = state.placeholders.findIndex((p) => p.id === id);
  if (i >= 0) state.placeholders.splice(i, 1);
}

function removePlaceholders(ids) {
  ids.forEach(removePlaceholder);
}

function setBusy(busy) {
  state.busy = busy;
  if (!busy) state.progress = 0;
}

function normalizeItem(raw, params, kind, dimsOverride) {
  const dims = dimsOverride || ratioDims(params);
  const isVideo = (raw.kind || (isVideoMode(kind) ? 'video' : 'image')) === 'video';
  const hasSeed = raw.seed !== undefined && raw.seed !== null && raw.seed !== '';
  const usedParams = hasSeed ? { ...params, seed: String(raw.seed) } : params;
  return {
    id: `it_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    kind: isVideo ? 'video' : 'image',
    url: raw.dataUrl || (Array.isArray(raw.frames) ? raw.frames[0] : ''),
    mime: raw.mime || 'image/png',
    frames: Array.isArray(raw.frames) ? raw.frames : null,
    poster: raw.poster || null,
    duration: raw.duration || params.duration || 0,
    width: raw.width || dims[0],
    height: raw.height || dims[1],
    mock: Boolean(raw.mock),
    mode: kind,
    prompt: params.prompt,
    negativePrompt: params.negativePrompt || '',
    params: usedParams,
    providerId: (isVideo ? state.config?.video?.provider : state.config?.image?.provider) || '',
    provider: (isVideo ? state.config?.video?.label : state.config?.image?.label) || state.config?.activeLabel || '',
    resolution: params.resolution || '',
    createdAt: Date.now(),
  };
}

/** 把一次生成结果加入画布、写入本地历史，并在指定了保存文件夹时自动落盘 */
function acceptItems(items) {
  const tasks = items.map((item) => {
    state.results.push(item);
    return saveRecord(item);
  });
  Promise.all(tasks).then(async (results) => {
    await loadRail();
    if (results.some((ok) => !ok)) toast('作品已生成，但历史记录保存失败', 'error');
  });
  if (state.saveDirName && items.length) autoSaveItems(items);
}

/** 生成完成后自动把结果写入已指定的保存文件夹（同名自动追加序号，不覆盖） */
async function autoSaveItems(items) {
  const results = await Promise.all(
    items.map(async (item, i) => {
      try {
        // 帧序列预览的视频（无真实视频文件）不落盘，避免把单帧当成视频保存
        if (item.kind === 'video' && item.frames?.length && !/^data:video\//i.test(item.url || '')) {
          return { ok: false, err: new Error('帧序列预览视频无实际视频文件') };
        }
        if (!item.url) return { ok: false, err: new Error('作品地址为空') };
        const ext = extFromMime(item.mime, item.kind);
        const base = `tatum-${stamp(new Date(item.createdAt || Date.now()))}`;
        const filename = items.length > 1 ? `${base}-${String(i + 1).padStart(2, '0')}.${ext}` : `${base}.${ext}`;
        const blob = await (await fetch(item.url)).blob();
        const saved = await saver.saveBlob(filename, blob);
        return { ok: true, saved };
      } catch (err) {
        return { ok: false, err };
      }
    })
  );
  const okList = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  if (okList.length) {
    const names = okList.map((r) => r.saved?.name).filter(Boolean);
    const label = names.length === 1 ? `${state.saveDirName}」/ ${names[0]}` : state.saveDirName;
    toast(`已自动保存 ${okList.length} 个作品到「${label}`, 'ok');
  }
  if (failed.length) {
    const gone = failed.some((r) => r.err?.code === 'DIR_MISSING' || r.err?.code === 'DIR_NOT_WRITABLE');
    if (gone) {
      try {
        await saver.resetDirectory();
      } catch {}
      state.saveDirName = '';
      state.saveDirPath = '';
      toast('保存文件夹不可用，已在结果区保留作品，请重新指定保存位置', 'error');
    } else {
      toast(`自动保存失败（${failed[0].err?.message || '未知原因'}），可点击下载手动保存`, 'error');
    }
  }
}

/** 用隐藏的 <video> 截取视频第一帧，返回 JPEG dataURL；失败时返回 null */
function captureVideoPoster(videoSrc, maxSide = 640) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        video.removeAttribute('src');
        video.load();
      } catch {
        // 忽略清理异常
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 8000);
    const draw = () => {
      try {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (!vw || !vh) return finish(null);
        const scale = Math.min(1, maxSide / Math.max(vw, vh));
        const w = Math.max(1, Math.round(vw * scale));
        const h = Math.max(1, Math.round(vh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(video, 0, 0, w, h);
        finish(canvas.toDataURL('image/jpeg', 0.86));
      } catch {
        finish(null);
      }
    };
    video.addEventListener('loadeddata', draw, { once: true });
    video.addEventListener('error', () => finish(null), { once: true });
    video.src = videoSrc;
    try {
      video.load();
    } catch {
      finish(null);
    }
  });
}

/** 给视频作品补第一帧封面：优先本地截帧，失败时回退服务商返回的图 */
async function attachVideoPoster(item, fallback = null) {
  if (item.kind !== 'video') return item;
  if (item.frames?.length) {
    if (!item.poster) item.poster = item.frames[0];
    return item;
  }
  if (item.url && /^data:video\//i.test(item.url)) {
    const poster = await captureVideoPoster(item.url);
    if (poster) item.poster = poster;
  }
  if (!item.poster && fallback) item.poster = fallback;
  return item;
}

export async function generate() {
  const error = validate();
  if (error) {
    toast(error, 'error');
    return;
  }
  const kind = state.mode;
  const params = buildParams();
  const perReference = state.mode === 'image2image' && state.perRef;
  const expectedCount = perReference ? Math.max(1, state.refImages.length) : Math.max(1, state.count || 1);
  const placeholderIds = perReference
    ? state.refImages.map((_, index) => addPlaceholder(state.refDims[index] ? [state.refDims[index].width, state.refDims[index].height] : undefined))
    : addPlaceholders(expectedCount);
  setBusy(true);
  try {
    const { taskId } = await createTask(kind, params);
    const result = await pollTask(taskId, (info) => placeholderIds.forEach((id) => updatePlaceholder(id, info)));
    if (result.status !== 'succeeded') throw new Error(result.error || '生成失败');
    removePlaceholders(placeholderIds);
    const items = await Promise.all(
      (result.items || []).map(async (raw) => {
        const item = normalizeItem(raw, params, kind);
        return attachVideoPoster(item, raw.poster || null);
      })
    );
    if (!items.length) throw new Error('未返回任何结果');
    acceptItems(items);
    toast(`已生成 ${items.length} 个作品`, 'ok');
  } catch (err) {
    removePlaceholders(placeholderIds);
    toast(err.message || '生成失败', 'error');
  } finally {
    setBusy(false);
  }
}

export function clearResults() {
  state.results.splice(0, state.results.length);
}

/* ============================================================
   保存位置与下载
   ============================================================ */

export async function initSaveLocation() {
  try {
    const info = await saver.getSaveFolder();
    if (info?.dir && info.exists !== false) {
      state.saveDirName = info.name || info.dir;
      state.saveDirPath = info.dir;
    } else {
      state.saveDirName = '';
      state.saveDirPath = '';
      if (info?.dir) saver.resetDirectory().catch(() => {});
    }
  } catch {
    state.saveDirName = '';
    state.saveDirPath = '';
  }
}

export function saveLocTitle() {
  return state.saveDirName
    ? `作品保存到「${state.saveDirPath || state.saveDirName}」，点击更换文件夹`
    : '作品默认下载到浏览器下载目录，点击指定文件夹';
}

let savePickSeq = 0;
export async function chooseSaveFolder() {
  if (!saver.isSupported()) {
    toast('当前环境不支持指定文件夹，请通过本地 Tatum 服务打开', 'error');
    return;
  }
  // 再次点击会取消上一次尚未关闭的选择框并重新弹出，避免旧窗口丢失后无法恢复
  const seq = ++savePickSeq;
  state.settings.picking = true;
  try {
    const result = await saver.pickDirectory();
    if (seq !== savePickSeq) return;
    if (result?.canceled) return;
    state.saveDirName = result.name || result.dir;
    state.saveDirPath = result.dir || '';
    toast(`作品将保存到「${state.saveDirName}」`, 'ok');
  } catch (err) {
    if (seq !== savePickSeq) return;
    toast(err?.message || '选择文件夹失败', 'error');
  } finally {
    if (seq === savePickSeq) state.settings.picking = false;
  }
}

export async function resetSaveFolder() {
  try {
    await saver.resetDirectory();
  } catch (err) {
    toast(err?.message || '恢复默认失败', 'error');
    return;
  }
  state.saveDirName = '';
  state.saveDirPath = '';
  toast('已恢复为浏览器默认下载目录', 'ok');
}

/** 作品的默认文件名（下载/自动保存以及灯箱里展示的图片名称都以此为准） */
export function fileNameOf(item) {
  const ext = extFromMime(item.mime, item.kind);
  return `tatum-${stamp(new Date(item.createdAt))}.${ext}`;
}

export async function downloadItem(item) {
  const filename = fileNameOf(item);
  if (state.saveDirName) {
    try {
      const blob = await (await fetch(item.url)).blob();
      const saved = await saver.saveBlob(filename, blob);
      toast(`已保存到「${state.saveDirName}」/ ${saved.name}`, 'ok');
      return;
    } catch (err) {
      const gone = err?.code === 'DIR_MISSING' || err?.code === 'DIR_NOT_WRITABLE';
      if (gone) {
        try {
          await saver.resetDirectory();
        } catch {}
        state.saveDirName = '';
        state.saveDirPath = '';
      }
      downloadUrl(item.url, filename);
      toast(
        gone
          ? '原保存文件夹不可用，已改用浏览器下载，请重新指定位置'
          : `写入文件夹失败（${err?.message || '未知原因'}），已改用浏览器下载`,
        'error'
      );
      return;
    }
  }
  downloadUrl(item.url, filename);
}

export async function copyPrompt(item, field = 'prompt') {
  const text = item[field] || item.params?.[field] || '';
  const label = field === 'negativePrompt' ? '负向提示词' : '提示词';
  const ok = await copyText(text);
  toast(ok ? label + '已复制' : '复制失败', ok ? 'ok' : 'error');
}

/* ============================================================
   继续修改
   ============================================================ */

async function rasterizeSvgBlob(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('底图读取失败'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width || 1024;
    const h = img.naturalHeight || img.height || 1024;
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height,
      originalWidth: w,
      originalHeight: h,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function itemToRefBase(item) {
  const res = await fetch(item.url);
  const blob = await res.blob();
  const isSvg = String(blob.type || item.mime || '').includes('svg');
  let prepared;
  if (isSvg) {
    prepared = await rasterizeSvgBlob(blob);
  } else {
    const file = blob.type ? blob : new File([blob], 'base.png', { type: item.mime || 'image/png' });
    prepared = await prepareImage(file, true);
    if (!prepared.originalWidth || !prepared.originalHeight) {
      const dims =
        (await measureDataUrl(prepared.dataUrl)) || { width: item.width || 1024, height: item.height || 1024 };
      prepared.originalWidth = dims.width;
      prepared.originalHeight = dims.height;
    }
  }
  return {
    id: item.id,
    dataUrl: prepared.dataUrl,
    originalWidth: Math.round(prepared.originalWidth || prepared.width || item.width || 1024),
    originalHeight: Math.round(prepared.originalHeight || prepared.height || item.height || 1024),
    item,
  };
}

export function shortText(str, max = 52) {
  const text = String(str || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function refineOriginLabel(item) {
  if (item.kind === 'video') return item.mode === 'text2video' ? '文生视频' : '图生视频';
  if (item.params?.refine) return '继续修改';
  return item.mode === 'image2image' ? '图生图' : '文生图';
}

/** 若正开着灯箱（历史记录里只有 blob URL），先转底图再关灯箱，否则 URL 会被回收 */
export async function openRefine(item) {
  if (!item || item.kind === 'video') return;
  if (state.busy) {
    toast('正在生成中，请稍候', 'error');
    return;
  }
  try {
    const base = await itemToRefBase(item);
    if (state.lightbox.open) closeLightbox();
    state.refine.base = base;
    state.refine.count = 1;
    state.refine.prompt = '';
    state.refine.open = true;
  } catch (err) {
    toast(err?.message || '读取底图失败', 'error');
  }
}

export function closeRefine() {
  state.refine.open = false;
  state.refine.base = null;
  state.refine.prompt = '';
}

export function appendRefineText(text) {
  state.refine.prompt = state.refine.prompt ? `${state.refine.prompt}，${text}` : text;
  state.refine._focus = (state.refine._focus || 0) + 1;
}

export async function runRefine() {
  const base = state.refine.base;
  if (!base) return;
  if (state.busy) {
    toast('正在生成中，请稍候', 'error');
    return;
  }
  const text = state.refine.prompt.trim();
  if (!text) {
    toast('请填写要修改的内容', 'error');
    return;
  }
  const jobParams = {
    prompt: text,
    negativePrompt: '',
    ratio: 'source',
    count: state.refine.count,
    style: 'none',
    refImages: [base.dataUrl],
    refSizes: [{ width: base.originalWidth, height: base.originalHeight }],
    perRef: false,
    strength: state.refine.strength,
    seed: '',
  };
  const metaParams = {
    prompt: text,
    negativePrompt: '',
    ratio: 'source',
    count: state.refine.count,
    style: 'none',
    strength: state.refine.strength,
    seed: '',
    refine: { baseId: base.id },
  };
  const dims = [base.originalWidth, base.originalHeight];
  closeRefine();

  const placeholderIds = addPlaceholders(state.refine.count, dims);
  setBusy(true);
  try {
    const { taskId } = await createTask('image2image', jobParams);
    const result = await pollTask(taskId, (info) => placeholderIds.forEach((id) => updatePlaceholder(id, info)));
    if (result.status !== 'succeeded') throw new Error(result.error || '修改失败');
    removePlaceholders(placeholderIds);
    const items = (result.items || []).map((raw) => normalizeItem(raw, metaParams, 'image2image', dims));
    if (!items.length) throw new Error('未返回任何结果');
    acceptItems(items);
    toast(`已生成 ${items.length} 个修改结果`, 'ok');
  } catch (err) {
    removePlaceholders(placeholderIds);
    toast(err.message || '修改失败', 'error');
  } finally {
    setBusy(false);
  }
}

/* ============================================================
   灯箱与参数复用
   ============================================================ */

const tempUrls = [];

export function openLightbox(item, source) {
  state.lightbox.item = item;
  state.lightbox.source = source;
  state.lightbox.open = true;
}

export function closeLightbox() {
  state.lightbox.open = false;
  state.lightbox.item = null;
  tempUrls.forEach((url) => URL.revokeObjectURL(url));
  tempUrls.length = 0;
}

export function modeLabelOf(item) {
  if (item.kind === 'video') return item.mode === 'text2video' ? '文生视频' : '图生视频';
  return item.mode === 'image2image' ? '图生图' : '文生图';
}

export function reuseParams(item) {
  const p = item.params || {};
  closeLightbox();
  state.mode =
    item.kind === 'video'
      ? item.mode === 'text2video'
        ? 'text2video'
        : 'image2video'
      : item.mode === 'image2image'
        ? 'image2image'
        : 'text2image';
  state.prompt = p.prompt || item.prompt || '';
  state.negative = p.negativePrompt || '';
  const savedSize = p.ratio === 'custom' ? parseSizeValue(p.size?.width, p.size?.height) : null;
  if (savedSize) state.customSize = savedSize;
  setRatio(savedSize ? 'custom' : p.ratio === 'custom' ? DEFAULT_RATIOS[state.mode] : p.ratio);
  state.style = state.styles.some((s) => s.id === p.style) ? p.style : 'none';
  state.skill = state.skills.some((s) => s.id === p.skill) ? p.skill : '';
  state.skillStyle = typeof p.skillStyle === 'string' ? p.skillStyle : '';
  state.count = Math.min(10, Math.max(1, Number(p.count) || 2));
  state.seed = p.seed || '';
  state.strength = p.strength || 0.65;
  state.resolution = normalizeResolution(p.resolution || '720p');
  state.duration = clampDuration(p.duration || 5);
  if (state.mode === 'image2image' && Array.isArray(p.refImages)) {
    state.refImages = p.refImages.slice();
    state.refDims = p.refImages.map((_, i) => {
      const size = Array.isArray(p.refSizes) ? p.refSizes[i] : null;
      return size && size.width && size.height ? { width: size.width, height: size.height } : null;
    });
    state.perRef = Boolean(p.perRef) && p.refImages.length > 1;
  }
  if (state.mode === 'image2video') state.firstFrame = p.firstFrame || '';
  syncSizeInputs();
  hydrateRefDims();
  toast('参数已回填到左侧面板', 'ok');
}

/* ============================================================
   历史记录
   ============================================================ */

let railUrls = [];

export async function loadRail() {
  let records = [];
  try {
    records = await db.list(60);
  } catch {
    records = [];
  }
  railUrls.forEach((url) => URL.revokeObjectURL(url));
  railUrls = [];
  const items = [];
  const pendingPosters = [];
  for (const record of records) {
    let source = null;
    if (record.kind === 'video') {
      if (record.poster instanceof Blob) source = record.poster;
      else if (record.frames?.length) source = record.frames[0];
    } else {
      source = record.blob;
    }
    if (!source && record.kind !== 'video') continue;
    let url = '';
    if (source) {
      url = URL.createObjectURL(source);
      railUrls.push(url);
    }
    items.push({ id: record.id, url, kind: record.kind, prompt: record.prompt || '', record });
    // 旧视频记录没有封面：从视频 Blob 截取第一帧补上，并写回历史记录
    if (record.kind === 'video' && !source && record.blob) {
      pendingPosters.push(record);
    }
  }
  state.rail.items = items;

  if (pendingPosters.length) {
    for (const record of pendingPosters) {
      const videoUrl = URL.createObjectURL(record.blob);
      railUrls.push(videoUrl);
      const dataUrl = await captureVideoPoster(videoUrl);
      if (!dataUrl) continue;
      let posterBlob = null;
      try {
        posterBlob = await db.dataUrlToBlob(dataUrl);
      } catch {
        // 忽略
      }
      const entry = state.rail.items.find((it) => it.id === record.id);
      if (entry) entry.url = posterBlob ? URL.createObjectURL(posterBlob) : dataUrl;
      if (posterBlob && entry?.url) railUrls.push(entry.url);
      if (posterBlob) {
        try {
          await db.add({ ...record, poster: posterBlob });
        } catch {
          // 写回失败不影响本次显示
        }
      }
    }
  }
}

function openRecord(record) {
  const item = {
    ...record,
    url: record.kind === 'video' && record.frames?.length ? '' : URL.createObjectURL(record.blob),
  };
  if (record.poster instanceof Blob) {
    item.poster = URL.createObjectURL(record.poster);
    tempUrls.push(item.poster);
  }
  if (record.kind === 'video' && record.frames?.length) {
    item.frames = record.frames.map((blob) => {
      const url = URL.createObjectURL(blob);
      tempUrls.push(url);
      return url;
    });
    item.url = item.frames[0];
  } else {
    tempUrls.push(item.url);
  }
  openLightbox(item, 'history');
}

export function openRailRecord(entry) {
  openRecord(entry.record);
}

export async function removeRecord(id) {
  await db.remove(id);
  toast('已从历史记录删除', 'ok');
  await loadRail();
}

export async function deleteLightboxFromHistory() {
  const item = state.lightbox.item;
  if (!item) return;
  await db.remove(item.id);
  closeLightbox();
  await loadRail();
  toast('已从历史记录删除', 'ok');
}

export async function clearHistory() {
  if (!window.confirm('清空本机保存的全部历史作品？此操作不可撤销。')) return;
  await db.clear();
  await loadRail();
  toast('历史记录已清空', 'ok');
}

/** 转成纯 JSON 数据，去掉 Vue reactive 代理与 undefined，保证可被 IndexedDB 结构化克隆 */
function toPlainData(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

async function saveRecord(item) {
  try {
    const record = {
      id: item.id,
      kind: item.kind,
      mode: item.mode,
      prompt: item.prompt,
      negativePrompt: item.negativePrompt,
      params: toPlainData(item.params),
      provider: item.provider,
      resolution: item.resolution,
      duration: item.duration,
      width: item.width,
      height: item.height,
      mock: item.mock,
      createdAt: item.createdAt,
      blob: await db.dataUrlToBlob(item.url),
    };
    if (item.frames?.length) {
      record.frames = await Promise.all(item.frames.map((f) => db.dataUrlToBlob(f)));
    }
    // 视频封面（第一帧截图）：以 dataURL 形式存成 Blob，历史列表直接用封面，避免把 mp4 当图片
    if (item.kind === 'video' && typeof item.poster === 'string') {
      if (item.poster.startsWith('data:')) {
        try {
          record.poster = await db.dataUrlToBlob(item.poster);
        } catch {
          // 忽略封面转换失败
        }
      } else if (/^https?:\/\//i.test(item.poster)) {
        record.poster = item.poster;
      }
    }
    await db.add(record);
    return true;
  } catch (err) {
    console.warn('保存历史记录失败', err?.name || '', err?.message || err);
    return false;
  }
}

/* ============================================================
   设置弹窗
   ============================================================ */

function providerShort(pid) {
  const found = state.settings.data?.providers?.find((p) => p.id === pid);
  return found?.short || found?.label || PROVIDER_SHORT[pid] || pid;
}

function fillSettingsForm(mode, data) {
  const { pid, field: modelField } = SETTINGS_MODELS[mode];
  const form = state.settings.form[mode];
  const d = data?.[pid] || {};
  const savedModel = String(d[modelField] || '').trim();
  form.pid = pid;
  form.apiKey = '';
  form.baseUrl = d.baseUrl || '';
  form.configured = Boolean(d.configured);
  form.hint = d.hint || '';
  form.model = savedModel;
  if (mode === 'image') form.quality = d.imageQuality || 'high';
  if (mode === 'video') form.resolution = normalizeVideoResolution(d.videoResolution, savedModel);
  form.defaultBaseUrl = data?.providers?.find((p) => p.id === pid)?.defaultBaseUrl || '';
}

function buildSettingsForm() {
  fillSettingsForm('image', state.settings.data);
  fillSettingsForm('video', state.settings.data);
}

export async function openSettings() {
  state.settings.open = true;
  state.settings.tab = 'image';
  state.settings.data = null;
  state.settings.error = null;
  state.settings.loading = true;
  try {
    const data = await fetchSettings();
    state.settings.data = data;
    buildSettingsForm();
  } catch (err) {
    state.settings.error = {
      stale: err.status === 404,
      message: err.message || '未知错误',
    };
  } finally {
    state.settings.loading = false;
  }
}

export function closeSettings() {
  state.settings.open = false;
}

function readFormModel(mode) {
  return String(state.settings.form[mode].model || '').trim();
}

export async function applySettings() {
  if (!state.settings.data || state.settings.saving) return;
  const imageModel = readFormModel('image');
  const videoModel = readFormModel('video');
  if (!imageModel && !videoModel) {
    toast('请至少填写图片或视频模型 ID', 'error');
    return;
  }
  const payload = {
    image: { provider: 'openai', model: imageModel, quality: state.settings.form.image.quality },
    video: {
      provider: 'ark',
      model: videoModel,
      resolution: normalizeVideoResolution(state.settings.form.video.resolution, videoModel),
    },
    providers: {
      openai: { apiKey: state.settings.form.image.apiKey.trim(), baseUrl: state.settings.form.image.baseUrl.trim() },
      ark: { apiKey: state.settings.form.video.apiKey.trim(), baseUrl: state.settings.form.video.baseUrl.trim() },
    },
  };
  state.settings.saving = true;
  try {
    const saved = await saveSettings(payload);
    state.settings.data = { ...state.settings.data, ...saved };
    await loadConfig();
    closeSettings();
    toast('图片和视频模型配置已应用', 'ok');
  } catch (err) {
    toast(err.message || '保存失败', 'error');
  } finally {
    state.settings.saving = false;
  }
}

export async function clearProviderKey(pid) {
  try {
    const saved = await saveSettings({ clearKeys: [pid] });
    state.settings.data = { ...state.settings.data, ...saved };
    await loadConfig();
    buildSettingsForm();
    toast(`${providerShort(pid)} 的密钥已清除`, 'ok');
  } catch (err) {
    toast(err.message || '清除失败', 'error');
  }
}

/* ============================================================
   初始化
   ============================================================ */

let initialized = false;

export async function initCreateState() {
  if (initialized) return;
  initialized = true;

  await restoreDraft();
  syncSizeInputs();

  // 任意表单变化后防抖写草稿（等价于旧版在各处显式调 scheduleDraftSave）
  watch(
    () => [
      state.mode,
      state.prompt,
      state.negative,
      state.ratio,
      state.ratios,
      state.customSize,
      state.style,
      state.skill,
      state.skillStyle,
      state.count,
      state.seed,
      state.strength,
      state.resolution,
      state.duration,
      state.perRef,
      state.refImages,
      state.refDims,
      state.firstFrame,
    ],
    scheduleDraftSave,
    { deep: true }
  );

  // 画幅 / 自定义尺寸 / 参考图尺寸 / 服务商变化时，把值同步回宽高输入框
  watch(
    () => [state.ratio, state.customSize, state.refDims, state.perRef, state.mode, state.config],
    () => syncSizeInputs(),
    { deep: true }
  );

  await loadConfig().catch(() => {});
  await loadRail();
  await initSaveLocation();

}
