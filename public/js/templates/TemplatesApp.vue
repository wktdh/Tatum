<!-- 作图模板管理页：列表、搜索、分组、新建/编辑/查看、复制、导入导出与删除 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import logoUrl from '../../tatum-logo.png';
import AuthUserButton from '../auth/AuthUserButton.vue';
import { fetchConfig } from '../api.js';
import TemplateForm from './TemplateForm.vue';
import {
  deleteTemplate,
  exportTemplate,
  fetchTemplates,
  importTemplate,
  templateAssetUrl,
} from './api.js';

const templates = ref([]);
const styles = ref([]);
const loading = ref(false);
const error = ref('');
const notice = ref('');
let noticeTimer = 0;
const activeTab = ref('all');
const keyword = ref('');
const editor = ref(null); // { template, readonly }
const importInput = ref(null);
const importing = ref(false);
const busyId = ref('');
const deleteTarget = ref(null);
const deleteError = ref('');
const deleting = ref(false);
const failedAssets = reactive({});

const skeletonSlots = Array.from({ length: 8 }, (_, i) => i);
const tabs = computed(() => [
  { id: 'all', label: '全部模板', count: templates.value.length },
  { id: 'builtin', label: '内置模板', count: templates.value.filter((t) => t.builtin).length },
  { id: 'mine', label: '我的模板', count: templates.value.filter((t) => !t.builtin).length },
]);

function assetFailKey(id, file) {
  return `${id}:${file}`;
}

function styleName(id) {
  if (!id || id === 'none') return '保持原样';
  const found = styles.value.find((s) => s.id === id);
  return found?.label || id;
}

function coverFile(t) {
  const candidates = [t.cover, ...(Array.isArray(t.samples) ? t.samples : [])].filter(Boolean);
  for (const file of candidates) {
    if (!failedAssets[assetFailKey(t.id, file)]) return file;
  }
  return '';
}

function coverSrc(t) {
  const file = coverFile(t);
  if (!file) return '';
  return templateAssetUrl(t.id, file, t.updatedAt || t.version || '');
}

function markCoverError(t) {
  const file = coverFile(t);
  if (file) failedAssets[assetFailKey(t.id, file)] = true;
}

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return templates.value.filter((t) => {
    if (activeTab.value === 'builtin' && !t.builtin) return false;
    if (activeTab.value === 'mine' && t.builtin) return false;
    if (!kw) return true;
    const haystack = [
      t.name,
      t.summary,
      t.category,
      styleName(t.style),
      ...(Array.isArray(t.tags) ? t.tags : []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(kw);
  });
});

const emptyText = computed(() => {
  if (keyword.value.trim()) return `没有找到包含「${keyword.value.trim()}」的模板`;
  if (activeTab.value === 'builtin') return '还没有内置模板';
  if (activeTab.value === 'mine') return '还没有我的模板，点击右上角「新建模板」或「导入模板」开始';
  return '还没有作图模板，点击右上角「新建模板」创建第一个';
});

function showNotice(message) {
  notice.value = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = '';
  }, 5000);
}

async function load(showLoading = true) {
  if (showLoading) loading.value = true;
  error.value = '';
  try {
    const [data, config] = await Promise.all([fetchTemplates(), fetchConfig().catch(() => null)]);
    templates.value = Array.isArray(data?.templates) ? data.templates : [];
    if (Array.isArray(config?.styles)) styles.value = config.styles;
  } catch (err) {
    error.value = err?.message || '读取模板失败';
  } finally {
    if (showLoading) loading.value = false;
  }
}

function openCreate() {
  editor.value = { template: null, readonly: false };
}

function openEdit(t) {
  editor.value = { template: t, readonly: false };
}

function openView(t) {
  editor.value = { template: t, readonly: true };
}

function closeEditor() {
  editor.value = null;
  // 编辑已有模板时封面/示例图会即时上传，取消关闭后也刷新列表中的图片
  load(false);
}

function onSaved(tpl, warning) {
  const existed = templates.value.some((t) => t.id === tpl.id);
  editor.value = null;
  load(false);
  const base = existed ? `已保存模板「${tpl.name}」` : `已创建模板「${tpl.name}」`;
  showNotice(warning ? `${base}；${warning}` : base);
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

async function exportOne(t) {
  if (busyId.value) return;
  busyId.value = `export:${t.id}`;
  error.value = '';
  try {
    const data = await exportTemplate(t.id);
    downloadJson(`tatum-template-${t.id}.json`, data);
    showNotice(`已导出模板「${t.name}」，可分享给其他账号导入`);
  } catch (err) {
    error.value = err?.message || '导出模板失败';
  } finally {
    busyId.value = '';
  }
}

async function duplicateTemplate(t) {
  if (busyId.value) return;
  busyId.value = `dup:${t.id}`;
  error.value = '';
  try {
    const data = await exportTemplate(t.id);
    const res = await importTemplate(data);
    await load(false);
    showNotice(`已复制为我的模板「${res?.template?.name || t.name}」`);
  } catch (err) {
    error.value = err?.message || '复制模板失败';
  } finally {
    busyId.value = '';
  }
}

function openImport() {
  if (importing.value) return;
  error.value = '';
  importInput.value?.click();
}

async function onImportPick(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  importing.value = true;
  error.value = '';
  try {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error('导入文件不是有效的 JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.template || typeof data.template !== 'object') {
      throw new Error('导入文件缺少模板数据（template 字段）');
    }
    const res = await importTemplate(data);
    await load(false);
    showNotice(`已导入模板「${res?.template?.name || data.template.name || '未命名'}」`);
  } catch (err) {
    error.value = err?.message || '导入模板失败';
  } finally {
    importing.value = false;
  }
}

function askDelete(t) {
  if (t.builtin) return;
  deleteTarget.value = t;
  deleteError.value = '';
}

function closeDelete() {
  if (deleting.value) return;
  deleteTarget.value = null;
  deleteError.value = '';
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await deleteTemplate(target.id);
    templates.value = templates.value.filter((t) => t.id !== target.id);
    deleteTarget.value = null;
    showNotice(`已删除模板「${target.name}」`);
  } catch (err) {
    deleteError.value = err?.message || '删除模板失败';
  } finally {
    deleting.value = false;
  }
}

function onKeydown(event) {
  if (event.key !== 'Escape') return;
  if (deleteTarget.value) closeDelete();
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
  load();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  clearTimeout(noticeTimer);
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <a class="logo" href="./" title="返回创作页"><img :src="logoUrl" alt="Tatum" /></a>
      <div class="brand-text">
        <h1>Tatum · 作图模板</h1>
        <p>把提示词、字段与默认参数固化为可复用模板，一键套用统一画风</p>
      </div>
    </div>
    <div class="topbar-right">
      <a class="ghost-btn" href="/library" title="素材库：复用已上传的图片与视频">素材库</a>
      <a class="ghost-btn" href="/batch" title="批量处理文件夹">批量处理</a>
      <a class="ghost-btn" href="/image" title="打开图片编辑器">图片编辑</a>
      <AuthUserButton />
    </div>
  </header>

  <main class="tpl-main">
    <section class="tpl-hero">
      <div class="tpl-hero-copy">
        <h2>作图模板</h2>
        <p>
          模板 = 提示词规则 + 动态字段 + 默认生成参数。保存一次，之后在创作页和批量页直接选模板、填字段，就能稳定复现同一套画风与构图。
        </p>
        <div class="tpl-hero-chips">
          <span>字段化填空</span>
          <span>默认参数带入</span>
          <span>导入 / 导出分享</span>
          <span>按账号隔离</span>
        </div>
      </div>
      <div class="tpl-hero-actions">
        <input
          ref="importInput"
          type="file"
          hidden
          accept=".json,application/json"
          @change="onImportPick"
        />
        <button type="button" class="ghost-btn tpl-btn" :disabled="importing" @click="openImport">
          <svg class="ic"><use href="#i-upload" /></svg>
          <span>{{ importing ? '导入中…' : '导入模板' }}</span>
        </button>
        <button type="button" class="primary tpl-primary-btn" @click="openCreate">
          <svg class="ic"><use href="#i-spark" /></svg>
          <span>新建模板</span>
        </button>
      </div>
    </section>

    <p v-if="error" class="tpl-alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="tpl-alert is-ok" role="status">{{ notice }}</p>

    <section class="tpl-toolbar">
      <div class="tpl-tabs" role="tablist" aria-label="模板分组">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          :class="{ active: activeTab === tab.id }"
          @click="activeTab = tab.id"
        >
          {{ tab.label }}<span>{{ tab.count }}</span>
        </button>
      </div>
      <div class="tpl-toolbar-right">
        <div class="tpl-search">
          <input v-model="keyword" type="search" placeholder="搜索模板名称、简介、标签…" aria-label="搜索模板" />
        </div>
        <button type="button" class="ghost-btn" :disabled="loading" @click="load()">
          <svg class="ic"><use href="#i-refresh" /></svg>
          <span>{{ loading ? '刷新中…' : '刷新' }}</span>
        </button>
      </div>
    </section>

    <div class="tpl-summary">
      共 {{ templates.length }} 个模板 · 内置 {{ tabs[1].count }} 个 · 我的 {{ tabs[2].count }} 个
      <template v-if="keyword.trim()"> · 当前筛选出 {{ filtered.length }} 个</template>
    </div>

    <div v-if="loading && !templates.length" class="tpl-grid" aria-busy="true" aria-label="正在读取模板">
      <article v-for="n in skeletonSlots" :key="`load-${n}`" class="tpl-card is-skeleton" aria-hidden="true">
        <div class="tpl-skel-cover"></div>
        <div class="tpl-card-body">
          <span class="tpl-skel-line is-title"></span>
          <span class="tpl-skel-line is-meta"></span>
          <span class="tpl-skel-line is-pills"></span>
          <span class="tpl-skel-line is-actions"></span>
        </div>
      </article>
    </div>

    <div v-else-if="!templates.length" class="tpl-empty">
      <svg class="ic"><use href="#i-stack" /></svg>
      <b>还没有作图模板</b>
      <span>点击右上角「新建模板」，把常用提示词、字段与默认参数保存下来；也可以导入别人分享的模板 JSON。</span>
      <button type="button" class="primary tpl-empty-btn" @click="openCreate">
        <svg class="ic"><use href="#i-spark" /></svg>
        <span>新建第一个模板</span>
      </button>
    </div>

    <div v-else-if="!filtered.length" class="tpl-empty tpl-empty-small">
      <b>{{ emptyText }}</b>
      <span>可以切换上方分组，或清空搜索关键词再试。</span>
    </div>

    <div v-else class="tpl-grid">
      <article v-for="t in filtered" :key="t.id" class="tpl-card">
        <button
          type="button"
          class="tpl-cover"
          :class="{ 'is-placeholder': !coverSrc(t) }"
          :title="coverSrc(t) ? `查看模板「${t.name}」` : `查看模板「${t.name}」`"
          @click="openView(t)"
        >
          <img
            v-if="coverSrc(t)"
            :src="coverSrc(t)"
            :alt="`${t.name} 封面`"
            loading="lazy"
            @error="markCoverError(t)"
          />
          <span v-else class="tpl-cover-placeholder">
            <svg class="ic"><use href="#i-stack" /></svg>
            <em>{{ t.builtin ? '内置模板' : '自定义模板' }}</em>
          </span>
          <span class="tpl-badge" :class="t.builtin ? 'is-builtin' : 'is-mine'">{{ t.builtin ? '内置' : '我的' }}</span>
          <span v-if="t.samples?.length" class="tpl-sample-count">{{ t.samples.length }} 张示例</span>
        </button>

        <div class="tpl-card-body">
          <div class="tpl-card-title">
            <b :title="t.name">{{ t.name }}</b>
            <span class="tpl-version">v{{ t.version || 1 }}</span>
          </div>
          <p class="tpl-card-summary" :class="{ 'is-empty': !t.summary }" :title="t.summary || ''">
            {{ t.summary || '未填写简介' }}
          </p>
          <div class="tpl-meta">
            <span class="tpl-pill">{{ t.category || '通用' }}</span>
            <span class="tpl-pill is-style">{{ styleName(t.style) }}</span>
            <span class="tpl-pill">{{ (t.fields || []).length }} 个字段</span>
          </div>
          <div v-if="t.tags?.length" class="tpl-tags">
            <span v-for="tag in t.tags.slice(0, 4)" :key="tag">#{{ tag }}</span>
            <span v-if="t.tags.length > 4" class="tpl-tags-more">+{{ t.tags.length - 4 }}</span>
          </div>
          <div class="tpl-card-actions">
            <button v-if="!t.builtin" type="button" class="tpl-act" :disabled="!!busyId" title="编辑模板" @click="openEdit(t)">
              <svg class="ic"><use href="#i-edit" /></svg><span>编辑</span>
            </button>
            <button v-else type="button" class="tpl-act" title="查看内置模板内容" @click="openView(t)">
              <svg class="ic"><use href="#i-image" /></svg><span>查看</span>
            </button>
            <button
              type="button"
              class="tpl-act"
              :disabled="!!busyId"
              title="复制为我的模板（含封面与示例图）"
              @click="duplicateTemplate(t)"
            >
              <svg class="ic"><use href="#i-copy" /></svg>
              <span>{{ busyId === `dup:${t.id}` ? '复制中…' : '复制' }}</span>
            </button>
            <button
              type="button"
              class="tpl-act"
              :disabled="!!busyId"
              title="导出为 JSON 文件，可分享或备份"
              @click="exportOne(t)"
            >
              <svg class="ic"><use href="#i-download" /></svg>
              <span>{{ busyId === `export:${t.id}` ? '导出中…' : '导出' }}</span>
            </button>
            <button
              v-if="!t.builtin"
              type="button"
              class="tpl-act is-danger"
              :disabled="!!busyId"
              title="删除模板"
              @click="askDelete(t)"
            >
              <svg class="ic"><use href="#i-trash" /></svg><span>删除</span>
            </button>
          </div>
        </div>
      </article>
    </div>
  </main>

  <TemplateForm
    v-if="editor"
    :template="editor.template"
    :readonly="editor.readonly"
    :styles="styles"
    @close="closeEditor"
    @saved="onSaved"
  />

  <Teleport to="body">
    <div v-if="deleteTarget" class="modal tpl-confirm-modal" role="dialog" aria-modal="true" aria-label="删除模板">
      <div class="modal-backdrop" @click="closeDelete"></div>
      <div class="modal-card tpl-confirm-card">
        <header class="modal-head">
          <div>
            <h3>删除模板</h3>
            <p>删除后无法恢复</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭" :disabled="deleting" @click="closeDelete">
            <svg class="ic"><use href="#i-close" /></svg>
          </button>
        </header>
        <div class="modal-body tpl-confirm-body">
          <p>
            将从本机 <code>templates/</code> 目录移除模板「<b>{{ deleteTarget.name }}</b>」及其封面、示例图。
          </p>
          <p class="tpl-confirm-note">已生成的历史作品与进行中的任务不受影响，只是之后不能再选择这个模板。</p>
          <p v-if="deleteError" class="tpl-confirm-error" role="alert">{{ deleteError }}</p>
        </div>
        <footer class="modal-foot">
          <div class="modal-actions">
            <button type="button" class="ghost-btn" :disabled="deleting" @click="closeDelete">取消</button>
            <button type="button" class="primary tpl-danger-btn" :disabled="deleting" @click="confirmDelete">
              {{ deleting ? '删除中…' : '确认删除' }}
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tpl-main {
  max-width: 1280px;
  margin: 0 auto;
  padding: 22px 22px 64px;
}
.tpl-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px 24px;
  flex-wrap: wrap;
  padding: 16px 18px;
  border: 1px solid #e2e7f0;
  border-radius: 14px;
  background:
    radial-gradient(420px 180px at 0% 0%, rgba(144, 192, 64, 0.16), transparent 70%),
    #fff;
  box-shadow: 0 2px 8px rgba(20, 26, 45, 0.03);
}
.tpl-hero-copy {
  flex: 1 1 420px;
  min-width: 0;
}
.tpl-hero-copy h2 {
  font-size: 16px;
  font-weight: 650;
  color: #232733;
  letter-spacing: 0.2px;
}
.tpl-hero-copy p {
  margin-top: 5px;
  max-width: 760px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #6b7186;
}
.tpl-hero-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}
.tpl-hero-chips span {
  padding: 2px 8px;
  border-radius: 99px;
  background: rgba(79, 143, 33, 0.08);
  border: 1px solid rgba(79, 143, 33, 0.16);
  color: #3c6f15;
  font-size: 10.5px;
  font-weight: 550;
}
.tpl-hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.tpl-btn {
  height: 38px;
  padding: 0 14px;
  border-radius: 10px;
  font-size: 12.5px;
}
.tpl-primary-btn {
  height: 38px;
  padding: 0 16px;
  border-radius: 10px;
  font-size: 13px;
  gap: 6px;
}
.tpl-primary-btn .ic {
  width: 15px;
  height: 15px;
}
.tpl-alert {
  margin: 12px 0 0;
  padding: 10px 13px;
  border-radius: 10px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37;
  font-size: 12.5px;
  line-height: 1.6;
  word-break: break-word;
}
.tpl-alert.is-ok {
  background: #f2f9ea;
  border-color: #cfe4bb;
  color: #3c6f15;
}
.tpl-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 18px;
}
.tpl-tabs {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: 11px;
  background: #eceef4;
  border: 1px solid #e2e5ee;
}
.tpl-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #6b7186;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.tpl-tabs button span {
  min-width: 18px;
  padding: 1px 5px;
  border-radius: 99px;
  background: rgba(31, 36, 48, 0.07);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.tpl-tabs button:hover {
  color: #2a2f3d;
}
.tpl-tabs button.active {
  background: #fff;
  color: #3c6f15;
  box-shadow: 0 1px 4px rgba(20, 26, 45, 0.1);
}
.tpl-tabs button.active span {
  background: #e3f0d8;
  color: #3c6f15;
}
.tpl-toolbar-right {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1 1 auto;
  justify-content: flex-end;
}
.tpl-search {
  flex: 0 1 260px;
  min-width: 150px;
}
.tpl-search input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  background: #fff;
  font-size: 12.5px;
  color: #1f2430;
  outline: none;
  box-sizing: border-box;
}
.tpl-search input:focus {
  border-color: rgba(79, 143, 33, 0.55);
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.tpl-summary {
  margin: 11px 2px 15px;
  font-size: 12px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
}
.tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 16px;
}
.tpl-card {
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid #e4e8f0;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgba(20, 26, 45, 0.03);
  transition: box-shadow 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}
.tpl-card:hover {
  border-color: #d0d7e5;
  box-shadow: 0 8px 22px rgba(20, 26, 45, 0.08);
  transform: translateY(-1px);
}
.tpl-cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  padding: 0;
  border: none;
  background: #eef1f6;
  overflow: hidden;
  cursor: pointer;
}
.tpl-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.25s ease;
}
.tpl-cover:hover img {
  transform: scale(1.025);
}
.tpl-cover.is-placeholder {
  background:
    radial-gradient(220px 130px at 78% 18%, rgba(163, 212, 85, 0.32), transparent 70%),
    linear-gradient(135deg, #f3f7ee, #edf1f7);
}
.tpl-cover-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  color: #7f8b72;
}
.tpl-cover-placeholder .ic {
  width: 30px;
  height: 30px;
  color: #7da64a;
}
.tpl-cover-placeholder em {
  font-style: normal;
  font-size: 11px;
  letter-spacing: 0.4px;
  color: #8a9480;
}
.tpl-badge {
  position: absolute;
  left: 9px;
  top: 9px;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.2px;
  color: #fff;
  pointer-events: none;
}
.tpl-badge.is-builtin {
  background: rgba(24, 30, 44, 0.72);
}
.tpl-badge.is-mine {
  background: #4f8f21;
}
.tpl-sample-count {
  position: absolute;
  right: 9px;
  bottom: 9px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(15, 19, 30, 0.62);
  color: #fff;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.tpl-card-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 11px 13px 11px;
  min-width: 0;
}
.tpl-card-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.tpl-card-title b {
  min-width: 0;
  font-size: 13.5px;
  font-weight: 650;
  color: #232733;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tpl-version {
  flex: none;
  font-size: 10.5px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
}
.tpl-card-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: #646b7d;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.6em;
}
.tpl-card-summary.is-empty {
  color: #a7adbc;
}
.tpl-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.tpl-pill {
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 6px;
  background: #f3f5f9;
  border: 1px solid #e8ebf2;
  color: #5f6677;
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tpl-pill.is-style {
  background: rgba(79, 143, 33, 0.07);
  border-color: rgba(79, 143, 33, 0.18);
  color: #3c6f15;
}
.tpl-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: #8a90a2;
  min-height: 17px;
}
.tpl-tags-more {
  color: #a3a9b8;
}
.tpl-card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px dashed #e9ecf3;
}
.tpl-act {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 6px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #6b7186;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease;
}
.tpl-act .ic {
  width: 14px;
  height: 14px;
}
.tpl-act:hover:not(:disabled) {
  background: #f1f3f8;
  color: #2a2f3d;
}
.tpl-act.is-danger:hover:not(:disabled) {
  background: #fff1f2;
  color: #b02a37;
}
.tpl-act:disabled {
  opacity: 0.45;
  cursor: default;
}
/* 骨架屏 */
.tpl-card.is-skeleton {
  pointer-events: none;
}
.tpl-card.is-skeleton:hover {
  border-color: #e4e8f0;
  box-shadow: 0 2px 8px rgba(20, 26, 45, 0.03);
  transform: none;
}
.tpl-skel-cover,
.tpl-skel-line {
  background: linear-gradient(90deg, #eef0f6 25%, #f8f9fc 37%, #eef0f6 63%);
  background-size: 400% 100%;
  animation: tpl-shimmer 1.3s ease-in-out infinite;
}
.tpl-skel-cover {
  width: 100%;
  aspect-ratio: 16 / 10;
}
.tpl-skel-line {
  display: block;
  height: 11px;
  border-radius: 6px;
}
.tpl-skel-line.is-title {
  width: 58%;
  height: 12px;
}
.tpl-skel-line.is-meta {
  width: 88%;
}
.tpl-skel-line.is-pills {
  width: 72%;
  height: 16px;
}
.tpl-skel-line.is-actions {
  width: 60%;
  height: 24px;
  margin-top: 6px;
  border-radius: 7px;
}
@keyframes tpl-shimmer {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: 0 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tpl-skel-cover,
  .tpl-skel-line {
    animation: none;
    background: #eef0f6;
  }
}
.tpl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 60px 20px;
  background: #fff;
  border: 1px solid #e7eaf2;
  border-radius: 15px;
  color: #8a90a2;
  font-size: 12.5px;
  line-height: 1.7;
  text-align: center;
}
.tpl-empty > .ic {
  width: 32px;
  height: 32px;
  color: #b5bbca;
}
.tpl-empty b {
  font-size: 14px;
  font-weight: 600;
  color: #3c4254;
}
.tpl-empty > span {
  max-width: 460px;
}
.tpl-empty-small {
  padding: 42px 20px;
}
.tpl-empty-btn {
  margin-top: 8px;
  height: 36px;
  padding: 0 16px;
  border-radius: 10px;
  font-size: 12.5px;
  gap: 6px;
}
.tpl-empty-btn .ic {
  width: 14px;
  height: 14px;
}
/* 删除确认 */
.modal-card.tpl-confirm-card {
  width: min(450px, 100%);
}
.modal-body.tpl-confirm-body {
  gap: 8px;
  padding: 16px 20px 14px;
}
.tpl-confirm-body p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: #4a5164;
  word-break: break-word;
}
.tpl-confirm-body b {
  color: #232733;
}
.tpl-confirm-body code {
  font-family: var(--mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #f1f2f7;
  border: 1px solid var(--line);
}
.tpl-confirm-note {
  color: #8a90a2 !important;
  font-size: 11.5px !important;
}
.tpl-confirm-error {
  margin-top: 4px !important;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37 !important;
  font-size: 12px !important;
}
.modal-actions .primary.tpl-danger-btn {
  background: linear-gradient(135deg, #b32436, #d63c4e);
  box-shadow: 0 6px 16px rgba(217, 47, 66, 0.24);
}
.modal-actions .primary.tpl-danger-btn:hover:not(:disabled) {
  box-shadow: 0 8px 20px rgba(217, 47, 66, 0.3);
}
@media (max-width: 760px) {
  .tpl-main {
    padding: 18px 14px 48px;
  }
  .tpl-grid {
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 12px;
  }
  .tpl-toolbar-right {
    width: 100%;
    justify-content: flex-start;
    flex-wrap: wrap;
  }
  .tpl-hero-actions {
    width: 100%;
  }
  .tpl-hero-actions .tpl-btn,
  .tpl-hero-actions .tpl-primary-btn {
    flex: 1 1 auto;
  }
}
@media (max-width: 560px) {
  .tpl-grid {
    grid-template-columns: 1fr;
  }
}
</style>
