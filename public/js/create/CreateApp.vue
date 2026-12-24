<!-- 创作页根组件：顶栏、左侧参数面板、结果区、历史栏与三个弹窗 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, watchEffect } from 'vue';
import logoUrl from '../../tatum-logo.png';
import ParamPanel from './components/ParamPanel.vue';
import ResultArea from './components/ResultArea.vue';
import HistoryRail from './components/HistoryRail.vue';
import LightboxModal from './components/LightboxModal.vue';
import TaskCenterModal from './components/TaskCenterModal.vue';
import SettingsModal from './components/SettingsModal.vue';
import RefineModal from './components/RefineModal.vue';
import SaveSkillModal from './components/SaveSkillModal.vue';
import DeleteSkillModal from './components/DeleteSkillModal.vue';
import ToastBar from './components/ToastBar.vue';
import AuthUserButton from '../auth/AuthUserButton.vue';
import {
  state,
  selectMode,
  generate,
  clearResults,
  chooseSaveFolder,
  saveLocTitle,
  generateLabel,
  modeDisabled,
  openSettings,
  openTaskCenter,
  closeTaskCenter,
  disposeTaskCenter,
  closeLightbox,
  closeSettings,
  closeRefine,
  closeSkillSave,
  saveSkill,
  closeSkillDelete,
  confirmSkillDelete,
  runRefine,
  onResetClick,
  MODE_INFO,
} from './state.js';

const MODES = [
  { id: 'text2image', label: '文生图', icon: 'wand' },
  { id: 'image2image', label: '图生图', icon: 'image' },
  { id: 'text2video', label: '文生视频', icon: 'spark' },
  { id: 'image2video', label: '图生视频', icon: 'video' },
];

const badge = computed(() => {
  if (state.configError) {
    return { text: '服务未连接', cls: 'is-error', title: '当前生效的模型服务商' };
  }
  const c = state.config;
  if (!c) return { text: '连接中…', cls: '', title: '当前生效的模型服务商' };
  const image = c.image || {
    provider: c.activeProvider,
    label: c.activeLabel,
    short: c.activeLabel,
    configured: c.configured,
  };
  const video = c.video || { provider: c.activeProvider, label: c.activeLabel, short: '', configured: true };
  const imagePending = image.provider !== 'mock' && !image.configured;
  const videoPending = video.provider !== 'mock' && !video.configured;
  const pending = imagePending || videoPending;
  const lines = [
    `图片模型：${image.label || image.provider}${imagePending ? '（请检查 API Key 和模型 ID）' : ''}`,
    `视频模型：${video.label || video.provider}${videoPending ? '（请检查 API Key 和模型 ID）' : ''}`,
  ];
  return {
    text: `图片 ${image.short || image.label}${imagePending ? '·待配置' : ''} · 视频 ${video.short || video.label}${
      videoPending ? '·待配置' : ''
    }`,
    cls: [
      image.provider === 'mock' && video.provider === 'mock' ? 'is-mock' : '',
      pending ? 'is-error' : '',
    ]
      .filter(Boolean)
      .join(' '),
    title: pending ? `${lines.join('\n')}\n点右上角齿轮填写` : lines.join('\n'),
  };
});

const modeTitle = (mode) => (modeDisabled(mode) ? '当前视频模型不支持视频生成' : '');

function toggleRail() {
  if (window.innerWidth <= 1180) state.rail.open = !state.rail.open;
  else state.rail.hidden = !state.rail.hidden;
}

function onKeydown(e) {
  if (state.skillDelete.open) {
    if (e.key === 'Escape') {
      closeSkillDelete();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmSkillDelete();
    }
    return;
  }
  if (state.skillSave.open) {
    if (e.key === 'Escape') {
      closeSkillSave();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      saveSkill();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (state.taskCenter.open) {
      closeTaskCenter();
      return;
    }
    if (state.refine.open) {
      closeRefine();
      return;
    }
    if (state.settings.open) {
      closeSettings();
      return;
    }
    if (state.lightbox.open) closeLightbox();
    return;
  }
  if (state.refine.open) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      runRefine();
    }
    return;
  }
  if (state.settings.open) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    generate();
  }
}

watchEffect(() => {
  document.body.style.overflow =
    state.settings.open ||
    state.taskCenter.open ||
    state.lightbox.open ||
    state.refine.open ||
    state.skillSave.open ||
    state.skillDelete.open
      ? 'hidden'
      : '';
});

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  disposeTaskCenter();
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <div class="logo"><img :src="logoUrl" alt="Tatum" /></div>
      <div class="brand-text">
        <h1>Tatum</h1>
        <p>文生图 · 图生图 · 文生视频 · 图生视频</p>
      </div>
    </div>
    <div class="topbar-right">
      <a class="ghost-btn" href="/templates" title="作图模板：把提示词、字段与默认参数保存为可复用模板">作图模板</a>
      <a class="ghost-btn" href="/library" title="素材库：复用已上传的图片与视频">素材库</a>
      <a class="ghost-btn" href="/video" title="裁剪、拼接、配乐与文字">视频编辑</a>
      <a class="ghost-btn" href="/image" title="直接编辑本地图片">图片编辑</a>
      <AuthUserButton />
      <span class="provider-badge" :class="badge.cls" :title="badge.title">
        <span class="dot"></span><span>{{ badge.text }}</span>
      </span>
      <a class="icon-btn" href="/batch" title="批量处理文件夹（多张并发、断点续跑）" aria-label="批量处理">
        <svg class="ic"><use href="#i-stack" /></svg>
      </a>
      <button
        type="button"
        class="icon-btn task-btn"
        :class="{ 'has-active': Boolean(state.taskCenter.activeTaskId) }"
        title="最近任务（保留 24 小时，刷新后可继续查看并载入结果）"
        aria-label="最近任务"
        @click="openTaskCenter"
      >
        <svg class="ic"><use href="#i-history" /></svg>
        <span v-if="state.taskCenter.activeTaskId" class="task-dot" aria-hidden="true"></span>
      </button>
      <button class="icon-btn" title="设置（模型与保存位置）" aria-label="设置" @click="openSettings">
        <svg class="ic"><use href="#i-gear" /></svg>
      </button>
      <button class="icon-btn" title="显示 / 隐藏历史记录" aria-label="历史记录" @click="toggleRail">
        <svg class="ic"><use href="#i-panel" /></svg>
      </button>
    </div>
  </header>

  <main class="layout" :class="{ 'rail-hidden': state.rail.hidden, 'rail-open': state.rail.open }">
    <aside class="panel">
      <div class="panel-top">
        <div class="mode-switch" role="tablist" aria-label="创作模式">
          <button
            v-for="m in MODES"
            :key="m.id"
            type="button"
            role="tab"
            :class="{ active: state.mode === m.id }"
            :disabled="modeDisabled(m.id)"
            :title="modeTitle(m.id)"
            @click="selectMode(m.id)"
          >
            <svg class="ic"><use :href="`#i-${m.icon}`" /></svg><span>{{ m.label }}</span>
          </button>
        </div>
        <button
          type="button"
          class="icon-btn reset-icon"
          title="重置参数：所有参数恢复默认值（模式、画幅、尺寸、描述、参考图等）"
          aria-label="重置参数"
          @click="onResetClick"
        >
          <svg class="ic"><use href="#i-reset" /></svg>
        </button>
      </div>

      <ParamPanel />
    </aside>

    <section class="stage">
      <div class="stage-head">
        <div class="stage-title">
          <h2>创作结果</h2>
          <span class="count-pill">{{ state.results.length }}</span>
        </div>
        <div class="stage-actions">
          <button type="button" class="primary" :disabled="state.busy" @click="generate">
            <svg class="ic"><use href="#i-spark" /></svg><span>{{ generateLabel() }}</span>
            <span class="bar" :style="{ width: `${state.progress}%` }"></span>
          </button>
          <button class="ghost-btn" :disabled="state.results.length === 0" @click="clearResults">
            <svg class="ic"><use href="#i-refresh" /></svg><span>清空画布</span>
          </button>
          <button
            class="ghost-btn loc-btn"
            type="button"
            :class="{ 'is-custom': Boolean(state.saveDirName) }"
            :title="saveLocTitle()"
            @click="chooseSaveFolder"
          >
            <svg class="ic"><use href="#i-folder" /></svg><span>{{ state.saveDirName || '下载目录' }}</span>
          </button>
        </div>
      </div>

      <ResultArea />
    </section>

    <HistoryRail />
  </main>

  <LightboxModal />
  <TaskCenterModal />
  <SettingsModal />
  <RefineModal />
  <SaveSkillModal />
  <DeleteSkillModal />
  <ToastBar />
</template>
