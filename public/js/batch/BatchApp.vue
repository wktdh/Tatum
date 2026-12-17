<!-- 批量处理页（Vue 3 单文件组件）：选择输入/输出文件夹，交由本地服务并发逐张处理。 -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import BatchImage from './BatchImage.vue';
import logoUrl from '../../tatum-logo.png';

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
let previousOverflow = '';

let formFilled = false;
let pollTimer = null;
let pollBusy = false;
let optionTimer = null;
let toastTimer = null;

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
});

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

async function start(limit) {
  clearTimeout(optionTimer);
  const opts = collectOptions();
  if (!opts.prompt.trim()) {
    toast('请先填写提示词', 'error');
    promptRef.value?.focus();
    return;
  }
  if (!status.value?.dirIn) {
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
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <a class="logo" href="./" title="返回创作页"><img :src="logoUrl" alt="Tatum" /></a>
      <div class="brand-text">
        <h1>Tatum · 批量处理</h1>
        <p>对一个文件夹里的图片按同一套提示词逐张生成</p>
      </div>
    </div>
    <div class="topbar-right">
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
          <span class="field-note">支持 png / jpg / jpeg / webp，含子文件夹</span>
        </div>

        <div class="batch-folders">
          <div class="batch-folder-row batch-input-folder">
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
          <div class="batch-folder-row">
            <div class="batch-folder-info">
              <span class="field-label">输出文件夹</span>
              <span class="batch-folder-path" :class="{ 'is-empty': !outDir }" :title="outDir">{{
                outDir || '默认：输入文件夹 / tatum-batch-out'
              }}</span>
            </div>
            <button type="button" class="ghost-btn" :disabled="pickDisabled" @click="pickFolder('out')">
              <svg class="ic"><use href="#i-folder" /></svg><span>选择输出</span>
            </button>
          </div>
        </div>

        <div class="batch-card-head batch-params-head">
          <h2>处理参数</h2>
          <span class="field-note">每张独立处理，按原图尺寸输出</span>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">提示词</span>
            <span class="field-note">所有图片共用</span>
          </div>
          <textarea
            ref="promptRef"
            v-model="form.prompt"
            rows="4"
            :disabled="running"
            placeholder="描述要对每张图片做的处理，例如：把背景替换成纯白摄影棚背景，保持主体不变"
            @input="onFormEdit"
          ></textarea>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">负向提示词</span>
            <span class="field-note">可选</span>
          </div>
          <input v-model="form.negativePrompt" type="text" :disabled="running" placeholder="不想出现的内容，可留空" @input="onFormEdit" />
        </div>

        <div class="batch-row-2">
          <div class="field">
            <div class="field-head"><span class="field-label">风格</span></div>
            <select v-model="form.style" :disabled="running" @change="onFormEdit">
              <option v-for="s in styleOptions" :key="s.id" :value="s.id">{{ s.label }}</option>
            </select>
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

        <div class="field">
          <div class="field-head">
            <span class="field-label">提示词 Skill</span>
            <span class="field-note">整批共用，统一画风</span>
          </div>
          <select :value="form.skill" :disabled="running" @change="onSkillChange($event.target.value)">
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
            @input="onFormEdit"
          />
          <span class="field-tip">当前图片模型若不接收该参数则仅作记录；数值越小越贴近原图。</span>
        </div>

        <div class="batch-cost-note">
          每张图片单独计费一次。建议先用「试跑 10 张」确认真实耗时、成图效果与费用，再全量运行；任务状态会自动保存，服务重启后可从断点继续，已完成图片不会重复计费。
        </div>

        <div class="batch-actions">
          <button type="button" class="primary" :disabled="running || inputPending" @click="start(0)">
            <svg class="ic"><use href="#i-spark" /></svg><span>开始批量处理</span>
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
                :key="`${dirIn}-${r.rel}-${r.updatedAt}`"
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
    </template>
  </dialog>

  <div class="toast" :class="[{ show: toastVisible }, toastType]" role="status" aria-live="polite">{{ toastText }}</div>
</template>
