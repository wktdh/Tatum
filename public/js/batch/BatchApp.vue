<!-- 批量处理页（Vue 3 单文件组件）：选择输入/输出文件夹，交由本地服务并发逐张处理。 -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import BatchImage from './BatchImage.vue';
import LibraryPicker from '../shared/LibraryPicker.vue';
import TemplateFields from '../templates/TemplateFields.vue';
import { previewTemplate, templateAssetUrl } from '../templates/api.js';
import {
  defaultTemplateValues,
  normalizeTemplateValues,
  templateNeedsPrompt,
  validateTemplateFields,
} from '../templates/fields.js';
import logoUrl from '../../tatum-logo.png';
import AuthUserButton from '../auth/AuthUserButton.vue';

const LOCAL_HEADERS = { 'X-Tatum-Local': '1' };

const status = ref(null);
const config = ref(null);
const modelName = ref('加载中…');
const modelError = ref(false);
const pickingTarget = ref('');
const inputDraft = ref(null);
const inputError = ref('');
const savingInput = ref(false);
let pickSeq = 0;
const promptRef = ref(null);
const preview = ref(null);
const previewDialog = ref(null);
const libraryOpen = ref(false);
const libraryInitial = ref([]);
let previousOverflow = '';

let formFilled = false;
let pollTimer = null;
let pollBusy = false;
let optionTimer = null;
let toastTimer = null;
let templatePreviewTimer = null;
let templatePreviewSeq = 0;
let strengthTouched = false;

const toastText = ref('');
const toastType = ref('');
const toastVisible = ref(false);

const form = reactive({
  prompt: '',
  negativePrompt: '',
  style: 'none',
  skill: '',
  skillStyle: '',
  strength: 0.65,
  concurrency: 6,
  // 作图模板：选中后整批共用 TemplateFields 填写的字段与模板提示词（与提示词 Skill 互斥）
  templateId: '',
  templateValues: {},
});

const templatePreview = reactive({ open: false, loading: false, error: '', prompt: '', negativePrompt: '' });

async function api(path, { method = 'GET', body = null, signal, timeout = 15000 } = {}) {
  const opts = { method, headers: { ...LOCAL_HEADERS }, signal: signal || AbortSignal.timeout(timeout) };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) throw new Error(data?.error || `请求失败（HTTP ${res.status}）`);
  return data;
}

function toast(msg, type = '') {
  toastText.value = msg;
  toastType.value = type;
  toastVisible.value = true;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastVisible.value = false;
  }, 3200);
}

function fmtDuration(ms) {
  if (!ms || ms < 0) return '—';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分 ${sec % 60} 秒`;
  const hour = Math.floor(min / 60);
  return `${hour} 小时 ${min % 60} 分`;
}

const STATUS_LABELS = { idle: '空闲', running: '运行中', paused: '已暂停', done: '全部完成' };

const statusKey = computed(() => status.value?.status || 'idle');
const statusLabel = computed(() => STATUS_LABELS[statusKey.value] || statusKey.value);
const running = computed(() => status.value?.status === 'running');
const total = computed(() => status.value?.total || 0);
const done = computed(() => status.value?.done || 0);
const failed = computed(() => status.value?.failed || 0);
const pending = computed(() => status.value?.pending || 0);
const activeCount = computed(() => status.value?.active || 0);
const pct = computed(() => {
  const t = total.value;
  return t ? Math.min(100, Math.round(((done.value + failed.value) / t) * 1000) / 10) : 0;
});
const progressText = computed(() => `${done.value + failed.value} / ${total.value}`);
const avgText = computed(() => (status.value?.avgMs ? fmtDuration(status.value.avgMs) : '—'));
const elapsedText = computed(() => (status.value?.elapsedMs ? fmtDuration(status.value.elapsedMs) : '—'));
const etaText = computed(() => (running.value && status.value?.etaMs ? fmtDuration(status.value.etaMs) : '—'));
const activeNames = computed(() => status.value?.activeNames || []);
const errors = computed(() => status.value?.errors || []);
const recent = computed(() => status.value?.recent || []);

function imageUrl(item, kind = 'output', full = false) {
  const query = new URLSearchParams({ rel: item.rel, kind, v: String(item.updatedAt || 0) });
  if (full) query.set('full', '1');
  return `/api/batch/image?${query}`;
}

async function openPreview(item) {
  preview.value = item;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  await nextTick();
  previewDialog.value?.showModal();
}

function closePreview() {
  previewDialog.value?.close();
}

function onPreviewClose() {
  preview.value = null;
  document.body.style.overflow = previousOverflow;
}

const dirIn = computed(() => status.value?.dirIn || '');
const outDir = computed(() => status.value?.outDir || '');
const inSource = computed(() => status.value?.inSource || 'folder');
const outMode = computed(() => status.value?.outMode || 'folder');
const libCount = computed(() => Number(status.value?.libCount) || 0);
const outPlaceholder = computed(() =>
  inSource.value === 'library' ? '请选择输出文件夹' : '默认：输入文件夹 / tatum-batch-out'
);
const inputValue = computed(() => inputDraft.value ?? dirIn.value);
const inputDirty = computed(() => inputValue.value.trim() !== dirIn.value);
const inputPending = computed(() => inputDirty.value || savingInput.value);

const styleOptions = computed(() => {
  const styles = Array.isArray(config.value?.styles) ? config.value.styles : [];
  return styles.length ? styles : [{ id: 'none', label: '无' }];
});

const skillOptions = computed(() => {
  const list = Array.isArray(config.value?.skills) ? config.value.skills : [];
  return list;
});

const activeSkill = computed(() => skillOptions.value.find((s) => s.id === form.skill) || null);

/* ============================================================
   作图模板：选择、字段填写、最终提示词预览与默认参数带入
   ============================================================ */

const imageTemplates = computed(() => {
  const list = Array.isArray(config.value?.templates) ? config.value.templates : [];
  return list.filter((t) => (t.kind || 'image') === 'image');
});
const templateGroups = computed(() => ({
  builtin: imageTemplates.value.filter((t) => t.builtin),
  mine: imageTemplates.value.filter((t) => !t.builtin),
}));
const templateCount = computed(() => templateGroups.value.builtin.length + templateGroups.value.mine.length);
const activeTemplate = computed(() => {
  if (!form.templateId) return null;
  return imageTemplates.value.find((t) => t.id === form.templateId) || null;
});
const templateCover = computed(() => {
  const t = activeTemplate.value;
  return t && t.cover ? templateAssetUrl(t.id, t.cover, t.updatedAt) : '';
});
const templateStyleLabel = computed(() => {
  const t = activeTemplate.value;
  if (!t || !t.style || t.style === 'none') return '';
  return styleOptions.value.find((s) => s.id === t.style)?.label || t.style;
});
const templateHasSlot = computed(() => /\{\{\s*prompt\s*\}\}/i.test(String(activeTemplate.value?.prompt || '')));
const templateNeedsExtra = computed(() => {
  const t = activeTemplate.value;
  return Boolean(t) && templateNeedsPrompt(t);
});
const promptTag = computed(() => {
  if (activeTemplate.value) {
    if (templateHasSlot.value) return '必填 · 填入模板';
    if (templateNeedsExtra.value) return '必填';
    return '可选 · 追加末尾';
  }
  return '必填 · 所有图片共用';
});
const promptPlaceholderText = computed(() => {
  const t = activeTemplate.value;
  if (!t) return '描述要对每张图片做的处理，例如：把背景替换成纯白摄影棚背景，保持主体不变';
  if (templateHasSlot.value) return '补充描述会填入模板的 {{prompt}} 占位，例如：背景换成纯白摄影棚，保持主体不变';
  if (templateNeedsExtra.value) return '模板正文为空，请填写要套用到整批图片的描述';
  return '可选：填写后追加到模板提示词末尾，留空则只用模板正文';
});
const previewNegative = computed(() => form.negativePrompt.trim() || templatePreview.negativePrompt || '');
const templateDefaultNegative = computed(() => activeTemplate.value?.negativePrompt || '');

function clearTemplatePreview() {
  templatePreviewSeq++;
  clearTimeout(templatePreviewTimer);
  templatePreviewTimer = null;
  templatePreview.loading = false;
  templatePreview.error = '';
  templatePreview.prompt = '';
  templatePreview.negativePrompt = '';
}

async function refreshTemplatePreview() {
  const tpl = activeTemplate.value;
  if (!tpl) return;
  clearTimeout(templatePreviewTimer);
  templatePreviewTimer = null;
  const seq = ++templatePreviewSeq;
  templatePreview.loading = true;
  templatePreview.error = '';
  try {
    const res = await previewTemplate({
      templateId: tpl.id,
      templateValues: { ...form.templateValues },
      style: form.style,
      prompt: form.prompt.trim(),
    });
    if (seq !== templatePreviewSeq || form.templateId !== tpl.id) return;
    templatePreview.prompt = res.prompt || '';
    templatePreview.negativePrompt = res.negativePrompt || '';
  } catch (err) {
    if (seq !== templatePreviewSeq) return;
    templatePreview.error = err?.message || '模板提示词预览失败';
    templatePreview.prompt = '';
    templatePreview.negativePrompt = '';
  } finally {
    if (seq === templatePreviewSeq) templatePreview.loading = false;
  }
}

function scheduleTemplatePreview() {
  if (!templatePreview.open || !activeTemplate.value) return;
  clearTimeout(templatePreviewTimer);
  templatePreviewTimer = setTimeout(() => {
    templatePreviewTimer = null;
    refreshTemplatePreview();
  }, 350);
}

function toggleTemplatePreview() {
  templatePreview.open = !templatePreview.open;
  if (templatePreview.open) refreshTemplatePreview();
  else clearTemplatePreview();
}

/** 选中模板：初始化字段默认值，带入未手动改过的改写幅度；显式风格回到「无」由模板自带风格生效 */
function onTemplateChange(value) {
  clearTemplatePreview();
  const tpl = imageTemplates.value.find((t) => t.id === value) || null;
  form.templateId = tpl ? tpl.id : '';
  form.templateValues = tpl ? defaultTemplateValues(tpl.fields || []) : {};
  if (tpl) {
    form.style = 'none';
    const defaultStrength = Number(tpl.defaults?.strength);
    if (!strengthTouched && Number.isFinite(defaultStrength)) {
      form.strength = Math.max(0.2, Math.min(0.95, defaultStrength));
    }
    if (templatePreview.open) refreshTemplatePreview();
    toast(`已选择模板「${tpl.name}」，所有图片共用模板提示词`, 'ok');
  }
  formFilled = true;
  onFormEdit();
}

function onTemplateValues(values) {
  const tpl = activeTemplate.value;
  if (!tpl) return;
  form.templateValues = normalizeTemplateValues(tpl.fields || [], values);
  formFilled = true;
  if (templatePreview.open) scheduleTemplatePreview();
  onFormEdit();
}

function onStrengthInput() {
  strengthTouched = true;
  onFormEdit();
}

function onStyleChange() {
  if (templatePreview.open && activeTemplate.value) scheduleTemplatePreview();
  onFormEdit();
}

function onPromptInput() {
  if (templatePreview.open && activeTemplate.value) scheduleTemplatePreview();
  onFormEdit();
}

/** 选中 Skill：自定义 Skill 自动带入保存的风格/负向词/描述（已有描述时保留） */
function onSkillChange(value) {
  form.skill = skillOptions.value.some((o) => o.id === value) ? value : '';
  const s = activeSkill.value;
  if (s?.custom && s.preset) {
    const p = s.preset;
    if (p.style && styleOptions.value.some((o) => o.id === p.style)) form.style = p.style;
    if (typeof p.skillStyle === 'string') form.skillStyle = p.skillStyle;
    if (typeof p.negativePrompt === 'string' && p.negativePrompt) form.negativePrompt = p.negativePrompt;
    if (!form.prompt.trim() && p.prompt) form.prompt = p.prompt;
  }
  onFormEdit();
}

const pickDisabled = computed(() => !status.value || running.value || activeCount.value > 0 || savingInput.value);
const resumeDisabled = computed(() => running.value || inputPending.value || !(status.value?.status === 'paused' && pending.value > 0));
const retryDisabled = computed(() => running.value || inputPending.value || failed.value === 0);
const resetDisabled = computed(() => running.value || total.value === 0);

async function loadConfig() {
  try {
    const cfg = await api('/api/config');
    config.value = cfg;
    modelName.value = cfg.image?.label || cfg.image?.provider || '未知模型';
    modelError.value = Boolean(cfg.image && cfg.image.configured === false);
  } catch {
    modelName.value = '连接失败';
  }
}

function fillFormFromStatus(st) {
  if (formFilled) return;
  formFilled = true;
  form.prompt = st.prompt || '';
  form.negativePrompt = st.negativePrompt || '';
  form.strength = Number(st.strength ?? 0.65);
  if (st.style && styleOptions.value.some((o) => o.id === st.style)) form.style = st.style;
  form.skill = st.skill && skillOptions.value.some((o) => o.id === st.skill) ? st.skill : '';
  form.skillStyle = st.skillStyle || '';
  form.concurrency = Number(st.concurrency || 6);
  if (st.templateId) {
    const tpl = imageTemplates.value.find((t) => t.id === st.templateId);
    if (tpl) {
      form.templateId = tpl.id;
      form.templateValues = normalizeTemplateValues(tpl.fields || [], st.templateValues || {});
      if (templatePreview.open) refreshTemplatePreview();
    }
  }
}

function collectOptions() {
  return {
    prompt: form.prompt,
    negativePrompt: form.negativePrompt,
    style: form.style || 'none',
    skill: form.skill || '',
    skillStyle: form.skillStyle || '',
    strength: Number(form.strength),
    concurrency: Number(form.concurrency) || 6,
    templateId: form.templateId || '',
    templateValues: { ...form.templateValues },
  };
}

function scheduleSaveOptions() {
  if (status.value?.status === 'running') return;
  clearTimeout(optionTimer);
  optionTimer = setTimeout(async () => {
    try {
      await api('/api/batch/options', { method: 'POST', body: collectOptions() });
    } catch {}
  }, 600);
}

function onFormEdit() {
  formFilled = true; // 用户已开始编辑，轮询刷新时不要再回填覆盖
  scheduleSaveOptions();
}

function applyStatus(st) {
  if (preview.value && (st.dirIn !== status.value?.dirIn || !st.total)) closePreview();
  status.value = st;
  if (!formFilled && (st.prompt || st.dirIn)) fillFormFromStatus(st);
}

function schedulePoll() {
  clearTimeout(pollTimer);
  const delay = status.value?.status === 'running' ? 1000 : 3000;
  pollTimer = setTimeout(refresh, delay);
}

async function refresh() {
  if (pollBusy) return;
  pollBusy = true;
  const before = status.value;
  try {
    const st = await api('/api/batch');
    if (status.value === before) applyStatus(st);
  } catch {
    // 服务未启动或重启中，静默重试
  } finally {
    pollBusy = false;
    schedulePoll();
  }
}

async function applyInputDir() {
  const dir = inputValue.value.trim();
  if (pickDisabled.value || !inputDirty.value || !dir) return;
  savingInput.value = true;
  inputError.value = '';
  try {
    const st = await api('/api/batch/input-dir', { method: 'POST', body: { dir } });
    if (pickingTarget.value === 'in') {
      pickSeq++;
      pickingTarget.value = '';
    }
    applyStatus(st);
    inputDraft.value = null;
    toast('已应用输入文件夹', 'ok');
  } catch (err) {
    inputError.value = err.message || '应用输入文件夹失败';
  } finally {
    savingInput.value = false;
  }
}

async function pickFolder(target) {
  if (pickDisabled.value) return;
  const seq = ++pickSeq;
  pickingTarget.value = target;
  try {
    const st = await api('/api/batch/pick', { method: 'POST', body: { target }, timeout: 310000 });
    if (seq !== pickSeq || st.canceled) return;
    applyStatus(st);
    if (target === 'in' && !savingInput.value) {
      inputDraft.value = null;
      inputError.value = '';
    }
    formFilled = true;
  } catch (err) {
    if (seq !== pickSeq) return;
    if (target === 'in') inputError.value = `${err.message || '选择文件夹失败'}。也可以直接粘贴路径。`;
    else toast(err.message || '选择文件夹失败', 'error');
  } finally {
    if (seq === pickSeq) pickingTarget.value = '';
  }
}

async function runAction(path, body = {}, okMsg = '') {
  try {
    const st = await api(path, { method: 'POST', body });
    applyStatus(st);
    if (okMsg) toast(okMsg, 'ok');
    return st;
  } catch (err) {
    toast(err.message || '操作失败', 'error');
    return null;
  }
}

async function changeSource(source) {
  if (pickDisabled.value || inSource.value === source) return;
  inputDraft.value = null;
  inputError.value = '';
  const st = await runAction('/api/batch/source', { inSource: source });
  if (st) schedulePoll();
}

async function changeOutMode(mode) {
  if (pickDisabled.value || outMode.value === mode) return;
  const st = await runAction('/api/batch/out-mode', { outMode: mode });
  if (st) schedulePoll();
}

async function openLibraryPicker() {
  if (pickDisabled.value) return;
  try {
    const data = await api('/api/batch/library-input');
    libraryInitial.value = Array.isArray(data.ids) ? data.ids : [];
  } catch {
    libraryInitial.value = [];
  }
  libraryOpen.value = true;
}

async function onLibraryPick(items) {
  libraryOpen.value = false;
  const ids = (Array.isArray(items) ? items : []).map((it) => it && it.id).filter(Boolean);
  if (!ids.length || pickDisabled.value) return;
  const st = await runAction('/api/batch/library-input', { ids }, `已选择 ${ids.length} 张素材`);
  if (st) schedulePoll();
}

async function start(limit) {
  clearTimeout(optionTimer);
  const opts = collectOptions();
  const tpl = activeTemplate.value;
  if (tpl) {
    const fieldError = validateTemplateFields(tpl.fields || [], form.templateValues);
    if (fieldError) {
      toast(fieldError, 'error');
      return;
    }
    if (templateNeedsExtra.value && !form.prompt.trim()) {
      toast('请填写补充描述', 'error');
      promptRef.value?.focus();
      return;
    }
  } else if (!opts.prompt.trim()) {
    toast('请先填写提示词', 'error');
    promptRef.value?.focus();
    return;
  }
  if (inSource.value === 'library') {
    if (!libCount.value) {
      toast('请先从素材库选择要处理的图片', 'error');
      return;
    }
    if (outMode.value === 'folder' && !outDir.value) {
      toast('请先选择输出文件夹', 'error');
      return;
    }
  } else if (!status.value?.dirIn) {
    toast('请先选择输入文件夹', 'error');
    return;
  }
  await runAction('/api/batch/start', { ...opts, limit: limit || 0 }, limit ? `试跑 ${limit} 张已开始` : '批量处理已开始');
  schedulePoll();
}

async function resetQueue() {
  await runAction('/api/batch/reset', {}, '队列已重置');
}

onMounted(async () => {
  await loadConfig();
  await refresh();
});

onBeforeUnmount(() => {
  if (preview.value) onPreviewClose();
  clearTimeout(pollTimer);
  clearTimeout(optionTimer);
  clearTimeout(toastTimer);
  clearTimeout(templatePreviewTimer);
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <a class="logo" href="./" title="返回创作页"><img :src="logoUrl" alt="Tatum" /></a>
      <div class="brand-text">
        <h1>Tatum · 批量处理</h1>
        <p>对一批图片按同一套提示词逐张生成，素材可来自本地文件夹或素材库</p>
      </div>
    </div>
    <div class="topbar-right">
      <a class="ghost-btn" href="/templates" title="作图模板：把提示词与字段保存为可复用模板">作图模板</a>
      <AuthUserButton />
      <span class="provider-badge" :class="{ 'is-error': modelError }" title="当前图片模型">
        <span class="dot"></span><span>{{ modelName }}</span>
      </span>
      <a class="icon-btn" href="./" title="返回创作页" aria-label="返回创作页">
        <svg class="ic"><use href="#i-close" /></svg>
      </a>
    </div>
  </header>

  <main class="batch-main">
    <div class="batch-grid">
      <section class="batch-card">
        <div class="batch-card-head">
          <h2>处理范围</h2>
          <span class="field-note">{{ inSource === 'library' ? '仅处理素材库中的图片，按原图尺寸输出' : '支持 png / jpg / jpeg / webp，含子文件夹' }}</span>
        </div>

        <div class="batch-source-row">
          <span class="field-label">输入来源</span>
          <div class="batch-seg" role="tablist" aria-label="输入来源">
            <button
              type="button"
              role="tab"
              :aria-selected="inSource === 'folder'"
              :class="{ active: inSource === 'folder' }"
              :disabled="pickDisabled"
              @click="changeSource('folder')"
            >
              本地文件夹
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="inSource === 'library'"
              :class="{ active: inSource === 'library' }"
              :disabled="pickDisabled"
              @click="changeSource('library')"
            >
              素材库
            </button>
          </div>
        </div>

        <div class="batch-folders">
          <div v-if="inSource === 'folder'" class="batch-folder-row batch-input-folder">
            <div class="batch-input-head">
              <label for="batch-input-dir" class="field-label">输入文件夹</label>
              <button type="button" class="ghost-btn" :disabled="pickDisabled" @click="pickFolder('in')">
                <svg class="ic"><use href="#i-folder" /></svg><span>{{ pickingTarget === 'in' ? '正在打开…' : '选择输入' }}</span>
              </button>
            </div>
            <form class="batch-input-path" @submit.prevent="applyInputDir">
              <input
                id="batch-input-dir"
                type="text"
                :value="inputValue"
                :title="inputValue"
                placeholder="粘贴完整文件夹路径"
                autocomplete="off"
                spellcheck="false"
                :disabled="pickDisabled"
                :aria-invalid="inputError ? 'true' : undefined"
                aria-describedby="batch-input-feedback"
                @input="inputDraft = $event.target.value; inputError = ''"
              />
              <button type="submit" class="ghost-btn" :disabled="pickDisabled || !inputDirty || !inputValue.trim()">
                {{ savingInput ? '正在检查…' : '应用' }}
              </button>
            </form>
            <span id="batch-input-feedback" aria-live="polite" class="field-note" :class="{ 'batch-input-error': inputError }">{{
              inputError || (inputDirty ? (total ? '应用新目录会清空当前队列进度' : '点击「应用」确认输入路径') : '')
            }}</span>
          </div>
          <div v-else class="batch-folder-row">
            <div class="batch-folder-info">
              <span class="field-label">输入素材</span>
              <span class="batch-folder-path" :class="{ 'is-empty': !libCount }">{{
                libCount ? `已从素材库选择 ${libCount} 张图片` : '尚未选择素材，从素材库中挑选要处理的图片'
              }}</span>
            </div>
            <button type="button" class="ghost-btn" :disabled="pickDisabled" @click="openLibraryPicker">
              <svg class="ic"><use href="#i-image" /></svg><span>{{ libCount ? '重新选择' : '从素材库选择' }}</span>
            </button>
          </div>

          <div class="batch-out-row">
            <div class="batch-out-head">
              <span class="field-label">输出位置</span>
              <div class="batch-seg" role="tablist" aria-label="输出位置">
                <button
                  type="button"
                  role="tab"
                  :aria-selected="outMode === 'folder'"
                  :class="{ active: outMode === 'folder' }"
                  :disabled="pickDisabled"
                  @click="changeOutMode('folder')"
                >
                  本地文件夹
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="outMode === 'library'"
                  :class="{ active: outMode === 'library' }"
                  :disabled="pickDisabled"
                  @click="changeOutMode('library')"
                >
                  素材库
                </button>
              </div>
            </div>
            <div v-if="outMode === 'folder'" class="batch-folder-row">
              <div class="batch-folder-info">
                <span class="field-label">输出文件夹</span>
                <span class="batch-folder-path" :class="{ 'is-empty': !outDir }" :title="outDir">{{
                  outDir || outPlaceholder
                }}</span>
              </div>
              <button type="button" class="ghost-btn" :disabled="pickDisabled" @click="pickFolder('out')">
                <svg class="ic"><use href="#i-folder" /></svg><span>选择输出</span>
              </button>
            </div>
            <div v-else class="batch-folder-row">
              <div class="batch-folder-info">
                <span class="batch-folder-path">处理结果会自动存入素材库的「图片」分类</span>
              </div>
              <a class="ghost-btn" href="/library" target="_blank" rel="noopener">
                <svg class="ic"><use href="#i-image" /></svg><span>打开素材库 ↗</span>
              </a>
            </div>
          </div>
        </div>

        <div class="batch-card-head batch-params-head">
          <h2>处理参数</h2>
          <span class="field-note">每张独立处理，按原图尺寸输出</span>
        </div>

        <div class="field tpl-pick">
          <div class="field-head">
            <span class="field-label">
              作图模板<span v-if="templateCount" class="tag">{{ templateCount }} 个</span>
            </span>
            <a class="field-action" href="/templates" title="新建、编辑、导入导出作图模板">管理模板</a>
          </div>
          <div class="select-wrap">
            <select
              name="templateId"
              aria-label="作图模板"
              :value="form.templateId"
              :disabled="running"
              @change="onTemplateChange($event.target.value)"
            >
              <option value="">不使用模板 / 纯提示词</option>
              <optgroup v-if="templateGroups.builtin.length" label="内置模板">
                <option v-for="t in templateGroups.builtin" :key="t.id" :value="t.id">
                  {{ t.name }} · v{{ t.version }}
                </option>
              </optgroup>
              <optgroup v-if="templateGroups.mine.length" label="我的模板">
                <option v-for="t in templateGroups.mine" :key="t.id" :value="t.id">
                  {{ t.name }} · v{{ t.version }}
                </option>
              </optgroup>
            </select>
            <svg class="ic"><use href="#i-chevron" /></svg>
          </div>
          <span v-if="!templateCount" class="field-tip">
            还没有可用模板：可到「管理模板」把提示词、字段与默认参数存成模板再套用到整批图片；不用模板时按下方共享提示词逐张处理。
          </span>
          <template v-else-if="activeTemplate">
            <div class="tpl-brief">
              <img v-if="templateCover" class="tpl-cover" :src="templateCover" :alt="`${activeTemplate.name} 封面`" />
              <div class="tpl-brief-text">
                <strong class="tpl-name">{{ activeTemplate.name }} <span class="tpl-version">v{{ activeTemplate.version }}</span></strong>
                <p v-if="activeTemplate.summary" class="tpl-summary">{{ activeTemplate.summary }}</p>
                <div class="tpl-tags">
                  <span v-if="activeTemplate.category">{{ activeTemplate.category }}</span>
                  <span v-if="templateStyleLabel">模板风格：{{ templateStyleLabel }}</span>
                  <span>{{ activeTemplate.fields?.length ? `${activeTemplate.fields.length} 个字段` : '无字段模板' }}</span>
                </div>
              </div>
            </div>
            <fieldset v-if="activeTemplate.fields?.length" class="tpl-fields-set" :disabled="running">
              <TemplateFields
                :fields="activeTemplate.fields"
                :values="form.templateValues"
                @update:values="onTemplateValues"
              />
            </fieldset>
            <div class="tpl-preview">
              <button
                type="button"
                class="tpl-preview-toggle"
                :aria-expanded="templatePreview.open"
                @click="toggleTemplatePreview"
              >
                <svg class="ic" :class="{ 'is-open': templatePreview.open }"><use href="#i-chevron" /></svg>
                <span>{{ templatePreview.open ? '收起最终提示词预览' : '预览最终提示词' }}</span>
              </button>
              <div v-if="templatePreview.open" class="tpl-preview-body">
                <div v-if="templatePreview.loading" class="field-note">正在组装模板提示词…</div>
                <div v-else-if="templatePreview.error" class="tpl-preview-error">{{ templatePreview.error }}</div>
                <template v-else>
                  <pre class="tpl-preview-text">{{ templatePreview.prompt || '（模板正文当前为空）' }}</pre>
                  <div v-if="previewNegative" class="tpl-preview-negative">
                    <b>负向词</b>
                    <span>{{ previewNegative }}</span>
                  </div>
                  <p class="field-tip">整批每张图片共用这段组装结果与模板默认参数；输出仍保持原图尺寸。</p>
                </template>
              </div>
            </div>
          </template>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">
              {{ activeTemplate ? '补充描述' : '提示词' }}<span class="tag">{{ promptTag }}</span>
            </span>
            <span class="field-note">所有图片共用</span>
          </div>
          <textarea
            ref="promptRef"
            v-model="form.prompt"
            rows="4"
            :disabled="running"
            :placeholder="promptPlaceholderText"
            @input="onPromptInput"
          ></textarea>
          <span v-if="activeTemplate" class="field-tip">
            <template v-if="templateHasSlot">模板正文含 <code v-pre>{{prompt}}</code>：这里的描述会填入该位置。</template>
            <template v-else>这里的描述会追加到模板提示词末尾，可按需留空。</template>
          </span>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">负向提示词</span>
            <span class="field-note">可选</span>
          </div>
          <input
            v-model="form.negativePrompt"
            type="text"
            :disabled="running"
            :placeholder="activeTemplate ? '留空则沿用模板默认负向词' : '不想出现的内容，可留空'"
            @input="onFormEdit"
          />
          <span v-if="activeTemplate && !form.negativePrompt.trim() && templateDefaultNegative" class="field-tip">
            留空则使用模板默认负向词：{{ templateDefaultNegative }}
          </span>
        </div>

        <div class="batch-row-2">
          <div class="field">
            <div class="field-head">
              <span class="field-label">风格</span>
            </div>
            <select v-model="form.style" name="style" aria-label="画面风格" :disabled="running" @change="onStyleChange">
              <option v-for="s in styleOptions" :key="s.id" :value="s.id">{{ s.label }}</option>
            </select>
            <span v-if="activeTemplate && templateStyleLabel" class="field-tip">选择其他风格会覆盖模板自带风格。</span>
          </div>
          <div class="field">
            <div class="field-head"><span class="field-label">并发数</span></div>
            <select v-model.number="form.concurrency" :disabled="running" @change="onFormEdit">
              <option :value="2">2 路 · 保守</option>
              <option :value="4">4 路</option>
              <option :value="6">6 路 · 推荐</option>
              <option :value="8">8 路</option>
              <option :value="10">10 路 · 最快</option>
            </select>
          </div>
        </div>

        <div v-if="!activeTemplate" class="field">
          <div class="field-head">
            <span class="field-label">提示词 Skill</span>
            <span class="field-note">整批共用，统一画风</span>
          </div>
          <select :value="form.skill" name="skill" aria-label="提示词 Skill" :disabled="running" @change="onSkillChange($event.target.value)">
            <option value="">不使用</option>
            <option v-for="s in skillOptions" :key="s.id" :value="s.id">{{ s.label || s.name }}</option>
          </select>
          <template v-if="activeSkill">
            <input
              v-model="form.skillStyle"
              type="text"
              maxlength="500"
              :disabled="running"
              placeholder="风格锁定：固定光线、色彩、质感（例如 warm editorial lighting, muted teal palette, 35mm film grain）"
              @input="onFormEdit"
            />
            <span class="field-tip">
              {{ activeSkill.hint || '选中后按 Skill 的提示词结构组装；整批共用同一段风格锁定' }}
            </span>
          </template>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">改写幅度</span>
            <span class="field-note">{{ Number(form.strength).toFixed(2) }}</span>
          </div>
          <input
            v-model.number="form.strength"
            type="range"
            min="0.2"
            max="0.95"
            step="0.05"
            :style="{ '--fill': `${((Number(form.strength) - 0.2) / 0.75) * 100}%` }"
            :disabled="running"
            @input="onStrengthInput"
          />
          <span class="field-tip">当前图片模型若不接收该参数则仅作记录；数值越小越贴近原图。</span>
        </div>

        <div class="batch-cost-note">
          每张图片单独计费一次。建议先用「试跑 10 张」确认真实耗时、成图效果与费用，再全量运行；任务状态会自动保存，服务重启后可从断点继续，已完成图片不会重复计费。
        </div>

        <div class="batch-actions">
          <button type="button" class="primary" :disabled="running || inputPending" @click="start(0)">
            <svg class="ic"><use href="#i-spark" /></svg><span>{{ activeTemplate ? '用此模板批量处理' : '开始批量处理' }}</span>
          </button>
          <button type="button" class="ghost-btn" :disabled="running || inputPending" @click="start(10)">
            <svg class="ic"><use href="#i-play" /></svg><span>试跑 10 张</span>
          </button>
          <button
            type="button"
            class="ghost-btn"
            :disabled="!running"
            @click="runAction('/api/batch/pause', {}, '已请求暂停，进行中的图片会跑完并保存')"
          >
            <svg class="ic"><use href="#i-pause" /></svg><span>暂停</span>
          </button>
          <button type="button" class="ghost-btn" :disabled="resumeDisabled" @click="runAction('/api/batch/resume', {}, '已继续处理')">
            <svg class="ic"><use href="#i-play" /></svg><span>继续</span>
          </button>
          <button
            type="button"
            class="ghost-btn"
            :disabled="retryDisabled"
            @click="runAction('/api/batch/retry', {}, '已重新排队失败图片')"
          >
            <svg class="ic"><use href="#i-refresh" /></svg><span>重试失败</span>
          </button>
          <button type="button" class="ghost-btn" :disabled="resetDisabled" @click="resetQueue">
            <svg class="ic"><use href="#i-close" /></svg><span>重置队列</span>
          </button>
        </div>
      </section>

      <section class="batch-card batch-status-card">
        <div class="batch-card-head">
          <h2>任务进度</h2>
          <span class="batch-status-pill" :class="`is-${statusKey}`">{{ statusLabel }}</span>
        </div>

        <div class="batch-progress">
          <div class="batch-progress-bar"><i :style="{ width: `${pct}%` }"></i></div>
          <div class="batch-progress-head">
            <b>{{ progressText }}</b>
            <span>{{ pct }}%</span>
          </div>
        </div>

        <div class="batch-stats">
          <div><span>总数</span><b>{{ total }}</b></div>
          <div><span>已完成</span><b class="ok">{{ done }}</b></div>
          <div><span>失败</span><b class="bad">{{ failed }}</b></div>
          <div><span>待处理</span><b>{{ pending }}</b></div>
          <div><span>进行中</span><b>{{ activeCount }}</b></div>
          <div><span>平均单张</span><b>{{ avgText }}</b></div>
          <div><span>已用时</span><b>{{ elapsedText }}</b></div>
          <div><span>预计剩余</span><b>{{ etaText }}</b></div>
        </div>

        <div v-if="status?.note" class="batch-note">{{ status.note }}</div>

        <div v-if="activeNames.length" class="batch-active-wrap">
          <div class="meta-title">正在处理</div>
          <div class="batch-active-list">
            <span v-for="(n, i) in activeNames" :key="`${i}-${n}`" class="batch-chip">{{ n }}</span>
          </div>
        </div>

        <div v-if="errors.length" class="batch-error-wrap">
          <div class="meta-title">失败原因汇总</div>
          <div class="batch-error-list">
            <div v-for="(e, i) in errors" :key="i" class="batch-error-item">
              <b>{{ e.count }} 张</b><span>{{ e.message }}</span>
            </div>
          </div>
        </div>

        <div class="batch-recent-wrap">
          <div class="meta-title">最近完成</div>
          <div class="batch-recent-list">
            <template v-if="recent.length">
              <button
                v-for="r in recent"
                :key="`${dirIn}-${r.libId || r.rel}-${r.updatedAt}`"
                type="button"
                class="batch-recent-item"
                :class="{ 'is-bad': r.state === 'failed' }"
                :aria-label="`${r.rel}，${r.state === 'failed' ? '查看原图与失败原因' : '查看原图与处理结果'}`"
                @click="openPreview(r)"
              >
                <BatchImage v-if="r.state === 'done' && r.out" :src="imageUrl(r)" :alt="`${r.rel} 处理结果`" />
                <div v-else class="batch-image batch-image-message">处理失败</div>
                <span class="batch-recent-name" :title="r.rel">{{ r.rel }}</span>
                <span class="batch-recent-meta" :title="r.error || ''">{{ r.state === 'failed' ? r.error || '失败' : fmtDuration(r.ms) }}</span>
              </button>
            </template>
            <div v-else class="batch-empty">暂无记录</div>
          </div>
        </div>
      </section>
    </div>
  </main>

  <dialog ref="previewDialog" class="batch-preview" aria-labelledby="batch-preview-title" @close="onPreviewClose" @click.self="closePreview">
    <template v-if="preview">
      <div class="batch-preview-head">
        <h2 id="batch-preview-title">{{ preview.rel }}</h2>
        <button type="button" class="icon-btn" aria-label="关闭预览" autofocus @click="closePreview">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </div>
      <div class="batch-preview-pair">
        <figure>
          <figcaption>原图</figcaption>
          <BatchImage :src="imageUrl(preview, 'input', true)" :alt="`${preview.rel} 原图`" />
        </figure>
        <figure>
          <figcaption>处理结果</figcaption>
          <BatchImage v-if="preview.state === 'done' && preview.out" :src="imageUrl(preview, 'output', true)" :alt="`${preview.rel} 处理结果`" />
          <div v-else class="batch-image batch-image-message">{{ preview.error || '处理失败' }}</div>
        </figure>
      </div>
      <div class="batch-preview-foot">
        <span class="batch-preview-tip">左为原图，右为处理结果；点击空白处或按 Esc 关闭。</span>
        <button type="button" class="ghost-btn" @click="closePreview">关闭</button>
      </div>
    </template>
  </dialog>

  <LibraryPicker
    v-if="libraryOpen"
    kind="image"
    :multiple="true"
    :initial="libraryInitial"
    title="从素材库选择要批量处理的图片"
    @close="libraryOpen = false"
    @confirm="onLibraryPick"
  />

  <div class="toast" :class="[{ show: toastVisible }, toastType]" role="status" aria-live="polite">{{ toastText }}</div>
</template>
