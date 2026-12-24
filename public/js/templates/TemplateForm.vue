<!-- 模板编辑弹窗：基本信息、封面/示例图、提示词与动态字段、默认生成参数、实时组装预览 -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  createTemplate,
  updateTemplate,
  uploadTemplateAsset,
  previewTemplate,
  templateAssetUrl,
} from './api.js';

const FIELD_TYPES = [
  { id: 'text', label: '单行文本' },
  { id: 'textarea', label: '多行文本' },
  { id: 'select', label: '下拉选项' },
  { id: 'slider', label: '滑杆' },
  { id: 'toggle', label: '开关' },
];
const RATIO_OPTIONS = [
  { value: '', label: '不设置（跟随当前页面）' },
  { value: '1:1', label: '1:1 · 正方形' },
  { value: '4:3', label: '4:3 · 横版' },
  { value: '3:4', label: '3:4 · 竖版' },
  { value: '16:9', label: '16:9 · 宽屏' },
  { value: '9:16', label: '9:16 · 竖屏' },
  { value: '21:9', label: '21:9 · 超宽' },
  { value: '3:2', label: '3:2 · 横版' },
  { value: '2:3', label: '2:3 · 竖版' },
];
const QUALITY_OPTIONS = [
  { value: '', label: '不设置（跟随全局设置）' },
  { value: 'auto', label: '自动' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
];
const ASSET_MAX_BYTES = 5 * 1024 * 1024;
const PROMPT_MAX = 8000;
const SAMPLE_SLOTS = [0, 1, 2, 3];

const props = defineProps({
  template: { type: Object, default: null },
  readonly: { type: Boolean, default: false },
  styles: { type: Array, default: () => [] },
});
const emit = defineEmits(['close', 'saved']);

const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,31}$/;

function toEditableField(raw = {}) {
  const type = FIELD_TYPES.some((t) => t.id === raw.type) ? raw.type : 'text';
  const options = Array.isArray(raw.options) ? raw.options : [];
  let defaultValue;
  if (type === 'toggle') defaultValue = Boolean(raw.default);
  else if (type === 'slider') defaultValue = Number.isFinite(Number(raw.default)) ? Number(raw.default) : 0;
  else if (type === 'select') defaultValue = String(raw.default ?? options[0] ?? '');
  else defaultValue = String(raw.default ?? '');
  return {
    key: raw.key || '',
    label: raw.label || '',
    type,
    required: Boolean(raw.required),
    defaultValue,
    optionsText: options.join(', '),
    min: Number.isFinite(Number(raw.min)) ? Number(raw.min) : 0,
    max: Number.isFinite(Number(raw.max)) ? Number(raw.max) : 100,
    step: Number.isFinite(Number(raw.step)) && Number(raw.step) > 0 ? Number(raw.step) : 1,
    placeholder: raw.placeholder || '',
    help: raw.help || '',
  };
}

const initial = props.template || {};
const form = reactive({
  name: initial.name || '',
  summary: initial.summary || '',
  category: initial.category || '',
  style: initial.style || 'none',
  tagsText: (initial.tags || []).join(', '),
  negativePrompt: initial.negativePrompt || '',
  skillStyle: initial.skillStyle || '',
  prompt: initial.prompt || '',
  fields: (initial.fields || []).map(toEditableField),
  defaults: {
    ratio: initial.defaults?.ratio || '',
    count: initial.defaults?.count ?? '',
    quality: initial.defaults?.quality || '',
    strength: initial.defaults?.strength ?? '',
  },
});

const current = ref(props.template ? JSON.parse(JSON.stringify(props.template)) : null);
const saving = ref(false);
const formError = ref('');
const promptEl = ref(null);

/* ---------- 字段编辑辅助 ---------- */
function parseOptions(text) {
  const seen = new Set();
  const list = [];
  for (const item of String(text || '').split(/[\n,，]/)) {
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    list.push(value);
  }
  return list;
}

function parseTags(text) {
  const seen = new Set();
  const list = [];
  for (const item of String(text || '').split(/[\n,，]/)) {
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    list.push(value);
  }
  return list;
}

function formatToken(key) {
  return `{{${key || '字段'}}}`;
}

function onFieldTypeChange(field, value) {
  const type = typeof value === 'string' && value ? value : field.type;
  field.type = type;
  if (type === 'select') {
    if (!parseOptions(field.optionsText).length) field.optionsText = '选项 A, 选项 B';
    const options = parseOptions(field.optionsText);
    if (!options.includes(String(field.defaultValue))) field.defaultValue = options[0] || '';
  } else if (type === 'slider') {
    const min = Number(field.min);
    const max = Number(field.max);
    const step = Number(field.step);
    if (!Number.isFinite(min)) field.min = 0;
    if (!Number.isFinite(max) || max <= Number(field.min)) field.max = Number(field.min) + 100;
    if (!Number.isFinite(step) || step <= 0) field.step = 1;
    field.defaultValue = Number(field.min) || 0;
  } else if (type === 'toggle') {
    field.defaultValue = false;
  } else {
    field.defaultValue = '';
  }
}

function onOptionsInput(field, rawValue) {
  const options = parseOptions(rawValue !== undefined ? rawValue : field.optionsText);
  if (options.length && !options.includes(String(field.defaultValue))) field.defaultValue = options[0];
}

function addField() {
  if (form.fields.length >= 20) {
    formError.value = '模板字段最多 20 个';
    return;
  }
  const used = new Set(form.fields.map((f) => f.key.trim()));
  let n = form.fields.length + 1;
  while (used.has(`field_${n}`)) n += 1;
  form.fields.push({
    key: `field_${n}`,
    label: `字段 ${n}`,
    type: 'text',
    required: false,
    defaultValue: '',
    optionsText: '',
    min: 0,
    max: 100,
    step: 1,
    placeholder: '',
    help: '',
  });
  formError.value = '';
}

function removeField(index) {
  form.fields.splice(index, 1);
}

function insertToken(key) {
  if (props.readonly || !key) return;
  const token = formatToken(key);
  const el = promptEl.value;
  if (!el) {
    form.prompt = `${form.prompt}${token}`;
    return;
  }
  const start = typeof el.selectionStart === 'number' ? el.selectionStart : form.prompt.length;
  const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
  form.prompt = `${form.prompt.slice(0, start)}${token}${form.prompt.slice(end)}`;
  nextTick(() => {
    el.focus();
    const pos = start + token.length;
    el.setSelectionRange(pos, pos);
  });
}

/* ---------- 风格下拉 ---------- */
const styleOptions = computed(() => {
  const list = props.styles.length ? props.styles : [{ id: 'none', label: '保持原样', prompt: '' }];
  if (form.style && !list.some((s) => s.id === form.style)) {
    return [{ id: form.style, label: form.style === 'none' ? '保持原样' : form.style, prompt: '' }, ...list];
  }
  return list;
});

/* ---------- 提交载荷 ---------- */
function buildPayload(forPreview = false) {
  const defaults = {};
  if (form.defaults.ratio) defaults.ratio = form.defaults.ratio;
  if (form.defaults.count !== '' && form.defaults.count !== null) defaults.count = Number(form.defaults.count);
  if (form.defaults.quality) defaults.quality = form.defaults.quality;
  if (form.defaults.strength !== '' && form.defaults.strength !== null) {
    const strength = Number(form.defaults.strength);
    defaults.strength = Number.isFinite(strength) ? strength : form.defaults.strength;
  }

  const fields = form.fields.map((f) => {
    const out = {
      key: f.key.trim(),
      label: f.label.trim(),
      type: f.type,
      required: Boolean(f.required),
    };
    if (f.placeholder.trim()) out.placeholder = f.placeholder.trim();
    if (f.help.trim()) out.help = f.help.trim();
    if (f.type === 'select') {
      out.options = parseOptions(f.optionsText);
      out.default = String(f.defaultValue ?? '');
    } else if (f.type === 'slider') {
      out.min = Number(f.min);
      out.max = Number(f.max);
      out.step = Number(f.step);
      out.default = Number(f.defaultValue);
    } else if (f.type === 'toggle') {
      out.default = Boolean(f.defaultValue);
    } else {
      out.default = String(f.defaultValue ?? '');
    }
    return out;
  });

  return {
    kind: current.value?.kind || 'image',
    name: form.name.trim() || (forPreview ? '未命名模板' : ''),
    summary: form.summary.trim(),
    category: form.category.trim(),
    style: form.style || 'none',
    negativePrompt: form.negativePrompt.trim(),
    skillStyle: form.skillStyle.trim(),
    prompt: form.prompt.trim(),
    fields,
    defaults,
    tags: parseTags(form.tagsText),
  };
}

function validateForm() {
  if (!form.name.trim()) return '请填写模板名称';
  if (form.name.trim().length > 40) return '模板名称不能超过 40 个字符';
  const seen = new Set();
  for (let i = 0; i < form.fields.length; i += 1) {
    const f = form.fields[i];
    const label = f.label.trim() || `第 ${i + 1} 个字段`;
    const key = f.key.trim();
    if (!FIELD_KEY_RE.test(key)) {
      return `字段「${label}」的标识需为小写字母开头的 2–32 位字母/数字/下划线，例如 job、tone`;
    }
    if (seen.has(key)) return `字段标识「${key}」重复`;
    seen.add(key);
    if (!f.label.trim()) return `第 ${i + 1} 个字段缺少标签`;
    if (f.type === 'select') {
      const options = parseOptions(f.optionsText);
      if (options.length < 2) return `字段「${label}」的选项至少需要 2 个`;
      if (options.length > 12) return `字段「${label}」的选项最多 12 个`;
      if (!options.includes(String(f.defaultValue))) return `字段「${label}」的默认值需在下拉选项内`;
    }
    if (f.type === 'slider') {
      const min = Number(f.min);
      const max = Number(f.max);
      const step = Number(f.step);
      const def = Number(f.defaultValue);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
        return `字段「${label}」的滑杆范围需满足 最小值 < 最大值`;
      }
      if (!Number.isFinite(step) || step <= 0) return `字段「${label}」的步长需大于 0`;
      if (!Number.isFinite(def) || def < min || def > max) {
        return `字段「${label}」的默认值需在 ${min}–${max} 之间`;
      }
    }
  }
  if (form.defaults.strength !== '' && form.defaults.strength !== null) {
    const strength = Number(form.defaults.strength);
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
      return '默认改写幅度需为 0–1 之间的数字';
    }
  }
  return '';
}

/* ---------- 实时组装预览 ---------- */
const preview = reactive({ prompt: '', negativePrompt: '', values: {}, error: '', loading: false });
let previewTimer = 0;
let previewSeq = 0;

const previewPayload = computed(() => buildPayload(true));
const previewValuesText = computed(() => {
  const entries = Object.entries(preview.values || {});
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'boolean' ? (value ? '是' : '否') : value === '' ? '（空）' : value}`)
    .join(' · ');
});

async function runPreview() {
  const seq = (previewSeq += 1);
  preview.loading = true;
  try {
    const data = await previewTemplate({ template: previewPayload.value, templateValues: {} });
    if (seq !== previewSeq) return;
    preview.prompt = data?.prompt || '';
    preview.negativePrompt = data?.negativePrompt || '';
    preview.values = data?.snapshot?.values || {};
    preview.error = '';
  } catch (err) {
    if (seq !== previewSeq) return;
    preview.error = err?.message || '组装预览失败';
    preview.prompt = '';
    preview.negativePrompt = '';
    preview.values = {};
  } finally {
    if (seq === previewSeq) preview.loading = false;
  }
}

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, 450);
}

watch(previewPayload, schedulePreview, { immediate: true });

/* ---------- 封面与示例图 ---------- */
const assetInput = ref(null);
const assetSlot = ref('');
const uploadingSlot = ref('');
const pending = reactive({
  cover: null,
  coverUrl: '',
  samples: [null, null, null, null],
  sampleUrls: ['', '', '', ''],
});

function revokePending() {
  if (pending.coverUrl) URL.revokeObjectURL(pending.coverUrl);
  pending.cover = null;
  pending.coverUrl = '';
  for (let i = 0; i < 4; i += 1) {
    if (pending.sampleUrls[i]) URL.revokeObjectURL(pending.sampleUrls[i]);
    pending.samples[i] = null;
    pending.sampleUrls[i] = '';
  }
}

function coverSrc() {
  if (!current.value?.id) return pending.coverUrl || '';
  if (!current.value.cover) return '';
  return templateAssetUrl(
    current.value.id,
    current.value.cover,
    current.value.updatedAt || current.value.version || ''
  );
}

function sampleSrc(index) {
  if (!current.value?.id) return pending.sampleUrls[index] || '';
  const prefix = `samples/${index + 1}.`;
  const file = (current.value.samples || []).find((item) => item.startsWith(prefix));
  if (!file) return '';
  return templateAssetUrl(
    current.value.id,
    file,
    current.value.updatedAt || current.value.version || ''
  );
}

function pickAsset(slot) {
  if (props.readonly || uploadingSlot.value || saving.value) return;
  assetSlot.value = slot;
  assetInput.value?.click();
}

async function uploadExisting(slot, file) {
  uploadingSlot.value = slot;
  try {
    const res = await uploadTemplateAsset(current.value.id, slot, file);
    if (res?.template) current.value = res.template;
    formError.value = '';
  } catch (err) {
    formError.value = err?.message || '上传模板图片失败';
  } finally {
    uploadingSlot.value = '';
  }
}

async function onAssetPick(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  const slot = assetSlot.value;
  if (!file || !slot) return;
  if (file.size > ASSET_MAX_BYTES) {
    formError.value = '模板图片不能超过 5 MB';
    return;
  }
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type) && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
    formError.value = '模板图片仅支持 PNG、JPEG 或 WebP';
    return;
  }
  formError.value = '';
  const sampleIndex = /^sample-([1-4])$/.exec(slot)?.[1];
  if (current.value?.id) {
    await uploadExisting(slot, file);
    return;
  }
  if (sampleIndex) {
    const idx = Number(sampleIndex) - 1;
    if (pending.sampleUrls[idx]) URL.revokeObjectURL(pending.sampleUrls[idx]);
    pending.samples[idx] = file;
    pending.sampleUrls[idx] = URL.createObjectURL(file);
  } else {
    if (pending.coverUrl) URL.revokeObjectURL(pending.coverUrl);
    pending.cover = file;
    pending.coverUrl = URL.createObjectURL(file);
  }
}

/* ---------- 保存与关闭 ---------- */
async function save() {
  if (props.readonly || saving.value) return;
  const invalid = validateForm();
  if (invalid) {
    formError.value = invalid;
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    const payload = buildPayload();
    const wasNew = !current.value?.id;
    let tpl;
    if (wasNew) {
      const res = await createTemplate(payload);
      tpl = res.template;
    } else {
      const res = await updateTemplate(current.value.id, payload);
      tpl = res.template;
    }
    current.value = tpl;

    // 新建模板时，所选封面/示例图在拿到模板 id 后再上传
    const warnings = [];
    if (wasNew) {
      const pendingList = [];
      if (pending.cover) pendingList.push({ slot: 'cover', label: '封面', file: pending.cover });
      pending.samples.forEach((file, index) => {
        if (file) pendingList.push({ slot: `sample-${index + 1}`, label: `示例图 ${index + 1}`, file });
      });
      for (const item of pendingList) {
        try {
          const res = await uploadTemplateAsset(tpl.id, item.slot, item.file);
          if (res?.template) {
            tpl = res.template;
            current.value = tpl;
          }
        } catch (err) {
          warnings.push(`${item.label}上传失败：${err?.message || '未知错误'}`);
        }
      }
    }
    emit('saved', current.value, warnings.length ? `模板已保存，但${warnings.join('；')}` : '');
  } catch (err) {
    formError.value = err?.message || '保存模板失败';
  } finally {
    saving.value = false;
  }
}

function requestClose() {
  if (saving.value) return;
  emit('close');
}

function onKeydown(event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  requestClose();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  clearTimeout(previewTimer);
  previewSeq += 1;
  revokePending();
});
</script>

<template>
  <Teleport to="body">
    <div class="modal tpl-form-modal" role="dialog" aria-modal="true" :aria-label="readonly ? '查看模板' : template ? '编辑模板' : '新建模板'">
      <div class="modal-backdrop" @click="requestClose"></div>
      <div class="modal-card tpl-form-card">
        <header class="modal-head">
          <div>
            <h3>{{ readonly ? '查看模板' : template ? '编辑模板' : '新建模板' }}</h3>
            <p>
              {{ readonly ? '内置模板为只读，可复制为我的模板后修改字段、提示词与默认参数' : '把提示词结构、动态字段与默认生成参数固化为可复用的作图模板' }}
            </p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭" :disabled="saving" @click="requestClose">
            <svg class="ic"><use href="#i-close" /></svg>
          </button>
        </header>

        <div class="modal-body tpl-form-body">
          <input
            ref="assetInput"
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            @change="onAssetPick"
          />

          <fieldset class="tpl-form-fieldset" :disabled="readonly">
            <!-- 基本信息 -->
            <section class="tpl-section">
              <div class="tpl-section-head">
                <span class="tpl-section-title">基本信息</span>
                <span class="tpl-section-note">模板名称与简介会显示在创作页的选择器里</span>
              </div>
              <div class="tpl-grid-2">
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">模板名称<span class="tag">必填</span></span>
                    <span class="field-note">{{ form.name.length }} / 40</span>
                  </div>
                  <input v-model="form.name" type="text" maxlength="40" placeholder="例如：角色卡 · 厚涂游戏头像" />
                </div>
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">分类</span>
                    <span class="field-note">{{ form.category.length }} / 30</span>
                  </div>
                  <input v-model="form.category" type="text" maxlength="30" placeholder="例如：角色 / 头像、商品图、海报" />
                </div>
              </div>
              <div class="field">
                <div class="field-head">
                  <span class="field-label">简介</span>
                  <span class="field-note">{{ form.summary.length }} / 200</span>
                </div>
                <input v-model="form.summary" type="text" maxlength="200" placeholder="一句话说明模板用途与适用场景" />
              </div>
              <div class="tpl-grid-2">
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">默认画面风格</span>
                    <span class="field-note">生成时会与风格锁定一起合并进提示词</span>
                  </div>
                  <div class="select-wrap">
                    <select v-model="form.style">
                      <option v-for="s in styleOptions" :key="s.id" :value="s.id">{{ s.label }}</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">标签</span>
                    <span class="field-note">用逗号分隔，最多 8 个</span>
                  </div>
                  <input v-model="form.tagsText" type="text" maxlength="160" placeholder="例如：头像, 游戏, 厚涂" />
                </div>
              </div>
            </section>

            <!-- 外观图片 -->
            <section class="tpl-section">
              <div class="tpl-section-head">
                <span class="tpl-section-title">封面与示例图</span>
                <span class="tpl-section-note">可选；PNG / JPEG / WebP，单张 ≤ 5 MB{{ current?.id ? '，替换后立即保存' : '，保存模板后一并上传' }}</span>
              </div>
              <div class="tpl-asset-grid">
                <div class="tpl-asset-slot">
                  <div class="tpl-asset-preview">
                    <img v-if="coverSrc()" :src="coverSrc()" alt="模板封面预览" />
                    <div v-else class="tpl-asset-empty">
                      <svg class="ic"><use href="#i-image" /></svg>
                      <span>暂无封面</span>
                    </div>
                  </div>
                  <div class="tpl-asset-foot">
                    <b>封面</b>
                    <button
                      type="button"
                      class="ghost-btn"
                      :disabled="!!uploadingSlot || saving"
                      @click="pickAsset('cover')"
                    >
                      {{ uploadingSlot === 'cover' ? '上传中…' : coverSrc() ? '更换' : '上传' }}
                    </button>
                  </div>
                </div>
                <div v-for="i in SAMPLE_SLOTS" :key="i" class="tpl-asset-slot">
                  <div class="tpl-asset-preview">
                    <img v-if="sampleSrc(i)" :src="sampleSrc(i)" :alt="`示例图 ${i + 1} 预览`" />
                    <div v-else class="tpl-asset-empty">
                      <svg class="ic"><use href="#i-image" /></svg>
                      <span>示例 {{ i + 1 }}</span>
                    </div>
                  </div>
                  <div class="tpl-asset-foot">
                    <b>示例 {{ i + 1 }}</b>
                    <button
                      type="button"
                      class="ghost-btn"
                      :disabled="!!uploadingSlot || saving"
                      @click="pickAsset(`sample-${i + 1}`)"
                    >
                      {{ uploadingSlot === `sample-${i + 1}` ? '上传中…' : sampleSrc(i) ? '更换' : '上传' }}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <!-- 提示词 -->
            <section class="tpl-section">
              <div class="tpl-section-head">
                <span class="tpl-section-title">提示词模板</span>
                <span class="tpl-section-note">用 <code v-pre>{{字段标识}}</code> 引用动态字段，空值会自动清理多余标点</span>
              </div>
              <div class="tpl-token-row">
                <span class="tpl-token-label">插入字段占位：</span>
                <template v-if="form.fields.length">
                  <button
                    v-for="(f, index) in form.fields"
                    :key="index"
                    type="button"
                    class="tpl-token-btn"
                    :disabled="!f.key.trim()"
                    :title="`在光标处插入 ${formatToken(f.key.trim())}`"
                    @click="insertToken(f.key.trim())"
                  >
                    {{ formatToken(f.key.trim()) }}
                  </button>
                </template>
                <span v-else class="tpl-token-empty">还没有字段，可在下方添加字段后再插入占位。</span>
              </div>
              <div class="field">
                <div class="field-head">
                  <span class="field-label">提示词正文</span>
                  <span class="field-note">{{ form.prompt.length }} / {{ PROMPT_MAX }}</span>
                </div>
                <textarea
                  ref="promptEl"
                  v-model="form.prompt"
                  class="tpl-prompt-input"
                  rows="7"
                  :maxlength="PROMPT_MAX"
                  placeholder="描述画面主体、构图与氛围，并用 {{字段}} 留出可替换内容，例如：厚涂游戏头像，{{job}}，{{tone}} 主色调…"
                ></textarea>
              </div>
              <div class="tpl-grid-2">
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">风格锁定</span>
                    <span class="field-note">{{ form.skillStyle.length }} / 500</span>
                  </div>
                  <textarea
                    v-model="form.skillStyle"
                    rows="3"
                    maxlength="500"
                    placeholder="整组作品固定保持的质感与笔触，例如：统一厚涂质感，边缘利落，配色统一"
                  ></textarea>
                </div>
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">默认负向提示词</span>
                    <span class="field-note">{{ form.negativePrompt.length }} / 1000</span>
                  </div>
                  <textarea
                    v-model="form.negativePrompt"
                    rows="3"
                    maxlength="1000"
                    placeholder="不希望出现的内容，例如：低清晰度，水印，多余手指"
                  ></textarea>
                </div>
              </div>
            </section>

            <!-- 动态字段 -->
            <section class="tpl-section">
              <div class="tpl-section-head">
                <div class="tpl-field-title-row">
                  <span class="tpl-section-title">动态字段</span>
                  <span class="tpl-section-note">最多 20 个；字段会渲染为填写表单，值替换到提示词占位中</span>
                </div>
                <button type="button" class="ghost-btn tpl-add-field-btn" @click="addField">
                  <svg class="ic"><use href="#i-spark" /></svg><span>添加字段</span>
                </button>
              </div>

              <p v-if="!form.fields.length" class="tpl-field-empty">
                还没有字段：这是纯提示词模板，可直接保存；也可以按需添加「职业 / 色调 / 是否戴帽」等字段，让使用时只需填空。
              </p>

              <div v-for="(f, index) in form.fields" :key="index" class="tpl-field-card">
                <header class="tpl-field-head">
                  <span class="tpl-field-index">字段 {{ index + 1 }}</span>
                  <button type="button" class="tpl-remove-btn" @click="removeField(index)">删除字段</button>
                </header>
                <div class="tpl-field-grid">
                  <div class="tpl-mini-field">
                    <span>字段标识（唯一）</span>
                    <input
                      v-model="f.key"
                      type="text"
                      maxlength="32"
                      placeholder="例如 job、tone"
                      spellcheck="false"
                      autocomplete="off"
                    />
                  </div>
                  <div class="tpl-mini-field">
                    <span>字段标签</span>
                    <input v-model="f.label" type="text" maxlength="24" placeholder="例如 职业、色调" />
                  </div>
                  <div class="tpl-mini-field">
                    <span>控件类型</span>
                    <div class="select-wrap">
                      <select v-model="f.type" @change="onFieldTypeChange(f, $event.target.value)">
                        <option v-for="t in FIELD_TYPES" :key="t.id" :value="t.id">{{ t.label }}</option>
                      </select>
                      <svg class="ic"><use href="#i-chevron" /></svg>
                    </div>
                  </div>
                  <label class="tpl-check">
                    <input v-model="f.required" type="checkbox" />
                    <span>必填字段</span>
                  </label>
                </div>

                <div class="tpl-field-grid">
                  <template v-if="f.type === 'select'">
                    <div class="tpl-mini-field tpl-span-2">
                      <span>下拉选项（用逗号或换行分隔，2–12 个）</span>
                      <input
                        v-model="f.optionsText"
                        type="text"
                        maxlength="400"
                        placeholder="例如：剑士, 法师, 游侠"
                        @change="onOptionsInput(f, $event.target.value)"
                      />
                    </div>
                    <div class="tpl-mini-field tpl-span-2">
                      <span>默认选项</span>
                      <div class="select-wrap">
                        <select v-model="f.defaultValue">
                          <option v-for="opt in parseOptions(f.optionsText)" :key="opt" :value="opt">{{ opt }}</option>
                          <option
                            v-if="f.defaultValue && !parseOptions(f.optionsText).includes(String(f.defaultValue))"
                            :value="f.defaultValue"
                          >
                            {{ f.defaultValue }}（不在选项中）
                          </option>
                        </select>
                        <svg class="ic"><use href="#i-chevron" /></svg>
                      </div>
                    </div>
                  </template>
                  <template v-else-if="f.type === 'slider'">
                    <div class="tpl-mini-field">
                      <span>最小值</span>
                      <input v-model.number="f.min" type="number" step="any" />
                    </div>
                    <div class="tpl-mini-field">
                      <span>最大值</span>
                      <input v-model.number="f.max" type="number" step="any" />
                    </div>
                    <div class="tpl-mini-field">
                      <span>步长</span>
                      <input v-model.number="f.step" type="number" min="0.0001" step="any" />
                    </div>
                    <div class="tpl-mini-field">
                      <span>默认值</span>
                      <input v-model.number="f.defaultValue" type="number" step="any" />
                    </div>
                  </template>
                  <template v-else-if="f.type === 'toggle'">
                    <label class="tpl-check tpl-span-2">
                      <input v-model="f.defaultValue" type="checkbox" />
                      <span>默认开启（占位替换为「是 / 否」）</span>
                    </label>
                  </template>
                  <template v-else>
                    <div class="tpl-mini-field tpl-span-2">
                      <span>默认值{{ f.type === 'text' ? '（≤ 200 字）' : '（≤ 1000 字）' }}</span>
                      <input
                        v-model="f.defaultValue"
                        type="text"
                        :maxlength="f.type === 'text' ? 200 : 1000"
                        placeholder="留空表示使用时由用户填写"
                      />
                    </div>
                  </template>
                  <div class="tpl-mini-field">
                    <span>占位提示（可选）</span>
                    <input v-model="f.placeholder" type="text" maxlength="80" placeholder="输入框提示文案" />
                  </div>
                  <div class="tpl-mini-field">
                    <span>字段说明（可选）</span>
                    <input v-model="f.help" type="text" maxlength="120" placeholder="显示在字段下方的小字" />
                  </div>
                </div>
              </div>
            </section>

            <!-- 默认生成参数 -->
            <section class="tpl-section">
              <div class="tpl-section-head">
                <span class="tpl-section-title">默认生成参数</span>
                <span class="tpl-section-note">选中模板时带入；用户在页面显式调整过的参数优先</span>
              </div>
              <div class="tpl-defaults-grid">
                <div class="tpl-mini-field">
                  <span>画幅</span>
                  <div class="select-wrap">
                    <select v-model="form.defaults.ratio">
                      <option v-for="opt in RATIO_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
                <div class="tpl-mini-field">
                  <span>生成数量</span>
                  <div class="select-wrap">
                    <select v-model="form.defaults.count">
                      <option value="">不设置（跟随当前页面）</option>
                      <option v-for="n in 10" :key="n" :value="n">{{ n }} 张</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
                <div class="tpl-mini-field">
                  <span>图片质量</span>
                  <div class="select-wrap">
                    <select v-model="form.defaults.quality">
                      <option v-for="opt in QUALITY_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
                <div class="tpl-mini-field">
                  <span>改写幅度（0–1，可选）</span>
                  <input
                    v-model="form.defaults.strength"
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    placeholder="例如 0.65"
                  />
                </div>
              </div>
            </section>
          </fieldset>

          <!-- 组装预览 -->
          <section class="tpl-section tpl-preview-section">
            <div class="tpl-section-head">
              <span class="tpl-section-title">组装预览</span>
              <span class="tpl-section-note">
                {{ preview.loading ? '正在组装…' : '按字段默认值实时组装，未填值会回退默认值' }}
              </span>
            </div>
            <div class="tpl-preview-box" aria-live="polite">
              <p v-if="preview.error" class="tpl-preview-error">组装预览：{{ preview.error }}</p>
              <template v-else>
                <p v-if="previewValuesText" class="tpl-preview-sub">字段取值：{{ previewValuesText }}</p>
                <pre v-if="preview.prompt" class="tpl-preview-prompt">{{ preview.prompt }}</pre>
                <p v-else class="tpl-preview-empty">填写提示词后，这里会显示最终提交给模型的完整提示词。</p>
                <p v-if="preview.negativePrompt" class="tpl-preview-sub">负向提示词：{{ preview.negativePrompt }}</p>
              </template>
            </div>
          </section>
        </div>

        <footer class="modal-foot">
          <div class="tpl-form-foot-info">
            <p v-if="formError" class="tpl-form-error" role="alert">{{ formError }}</p>
            <p v-else class="modal-note">
              {{ readonly ? '内置模板随程序提供，不可修改或删除；可先复制为我的模板再调整。' : '保存后立即生效；模板以本地文件保存在 templates/ 目录，封面与示例图存于模板目录内。' }}
            </p>
          </div>
          <div class="modal-actions">
            <button type="button" class="ghost-btn" :disabled="saving" @click="requestClose">
              {{ readonly ? '关闭' : '取消' }}
            </button>
            <button v-if="!readonly" type="button" class="primary" :disabled="saving" @click="save">
              {{ saving ? '保存中…' : current?.id ? '保存修改' : '保存模板' }}
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.modal.tpl-form-modal {
  z-index: 160;
}
.modal-card.tpl-form-card {
  width: min(960px, 100%);
  max-height: min(92vh, 900px);
}
.modal-head .icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.modal-body.tpl-form-body {
  padding: 16px 20px 18px;
  gap: 14px;
}
.tpl-form-fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.tpl-form-fieldset:disabled {
  opacity: 0.92;
}
.tpl-section {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 13px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #fbfcfe;
}
.tpl-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
}
.tpl-section-title {
  font-size: 13px;
  font-weight: 650;
  color: #2c3242;
  letter-spacing: 0.1px;
}
.tpl-section-note {
  font-size: 11px;
  line-height: 1.55;
  color: var(--muted-2);
}
.tpl-section-note code {
  font-family: var(--mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #eef1f7;
  border: 1px solid var(--line);
  color: #3c6f15;
}
.tpl-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.tpl-form-body textarea,
.tpl-form-body input[type='text'],
.tpl-form-body input[type='number'] {
  font-size: 12.5px;
}
.tpl-form-body textarea {
  padding: 8px 10px;
  line-height: 1.65;
}
.tpl-form-body input[type='text'],
.tpl-form-body input[type='number'] {
  height: 36px;
  padding: 0 10px;
}
.tpl-form-body .select-wrap select {
  font-size: 12.5px;
  padding: 8px 32px 8px 10px;
}
.tpl-prompt-input {
  min-height: 138px;
  font-family: var(--font);
  resize: vertical;
}
.tpl-field-title-row {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
}
.tpl-add-field-btn {
  height: 30px;
  padding: 0 10px;
  color: #3c6f15;
  border-color: rgba(79, 143, 33, 0.32);
  background: rgba(79, 143, 33, 0.06);
}
.tpl-add-field-btn:hover:not(:disabled) {
  background: rgba(79, 143, 33, 0.12);
  border-color: rgba(79, 143, 33, 0.5);
  color: #2f5911;
}
.tpl-field-empty {
  margin: 0;
  padding: 11px 12px;
  border: 1px dashed #d8deea;
  border-radius: 10px;
  background: #fff;
  font-size: 12px;
  line-height: 1.7;
  color: var(--muted-2);
}
.tpl-field-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid #e1e6ef;
  border-radius: 11px;
  background: #fff;
}
.tpl-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tpl-field-index {
  font-size: 11.5px;
  font-weight: 650;
  color: #5f6677;
}
.tpl-remove-btn {
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 550;
  color: #b02a37;
  background: transparent;
  transition: background 0.14s ease;
}
.tpl-remove-btn:hover:not(:disabled) {
  background: #fff1f2;
}
.tpl-field-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
}
.tpl-span-2 {
  grid-column: span 2;
}
.tpl-mini-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.tpl-mini-field > span {
  font-size: 11px;
  font-weight: 600;
  color: #525a6b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tpl-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  min-width: 0;
  font-size: 12px;
  color: #4a5164;
  cursor: pointer;
  user-select: none;
}
.tpl-check input[type='checkbox'] {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  flex: 0 0 auto;
}
.tpl-token-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 24px;
}
.tpl-token-label,
.tpl-token-empty {
  font-size: 11px;
  color: var(--muted-2);
}
.tpl-token-btn {
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.5;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid rgba(79, 143, 33, 0.26);
  background: rgba(79, 143, 33, 0.07);
  color: #3c6f15;
  transition: 0.14s ease;
}
.tpl-token-btn:hover:not(:disabled) {
  background: rgba(79, 143, 33, 0.14);
  border-color: rgba(79, 143, 33, 0.45);
}
.tpl-token-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.tpl-asset-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.tpl-asset-slot {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
  min-width: 0;
}
.tpl-asset-preview {
  aspect-ratio: 4 / 3;
  display: grid;
  place-items: center;
  background: repeating-conic-gradient(#f0f1f5 0% 25%, #fafbfd 0% 50%) 50% / 14px 14px;
  overflow: hidden;
}
.tpl-asset-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.tpl-asset-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  color: #a3a9b8;
  font-size: 10.5px;
}
.tpl-asset-empty .ic {
  width: 20px;
  height: 20px;
}
.tpl-asset-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 5px 6px 5px 8px;
  border-top: 1px solid var(--line);
}
.tpl-asset-foot b {
  font-size: 11px;
  font-weight: 600;
  color: #4a5164;
  white-space: nowrap;
}
.tpl-asset-foot .ghost-btn {
  height: 25px;
  padding: 0 7px;
  font-size: 11px;
  border-radius: 7px;
}
.tpl-defaults-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.tpl-preview-section {
  background: #fff;
}
.tpl-preview-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-height: 58px;
  padding: 11px 12px;
  border: 1px solid #e1e6ef;
  border-radius: 10px;
  background: #fcfdff;
}
.tpl-preview-prompt {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--font);
  font-size: 12.5px;
  line-height: 1.75;
  color: #2c3242;
  max-height: 170px;
  overflow-y: auto;
}
.tpl-preview-empty {
  margin: 0;
  font-size: 12px;
  color: var(--muted-2);
}
.tpl-preview-sub {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  color: #6b7186;
  word-break: break-word;
}
.tpl-preview-error {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: #b02a37;
}
.tpl-form-foot-info {
  flex: 1 1 240px;
  min-width: 0;
}
.tpl-form-error {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: #b02a37;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  border-radius: 8px;
  padding: 6px 9px;
  word-break: break-word;
}
.tpl-form-body .field-head .field-note {
  white-space: nowrap;
}
.tpl-form-body .field {
  gap: 5px;
}
@media (max-width: 820px) {
  .tpl-grid-2,
  .tpl-defaults-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tpl-field-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tpl-asset-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 560px) {
  .tpl-grid-2,
  .tpl-defaults-grid,
  .tpl-field-grid {
    grid-template-columns: 1fr;
  }
  .tpl-span-2 {
    grid-column: auto;
  }
  .tpl-asset-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
