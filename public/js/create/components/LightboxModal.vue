<!-- 作品灯箱：大图/视频预览 + 元信息 + 操作 -->
<script setup>
import { computed } from 'vue';
import MediaView from './MediaView.vue';
import {
  state,
  closeLightbox,
  openRefine,
  editVideo,
  downloadItem,
  copyPrompt,
  reuseParams,
  deleteLightboxFromHistory,
  canSaveToLibrary,
  saveItemToLibrary,
  modeLabelOf,
  fileNameOf,
} from '../state.js';

const canSaveLib = computed(() => canSaveToLibrary(state.lightbox.item));
const savingLib = computed(() => Boolean(state.lightbox.item && state.library.saving[state.lightbox.item.id]));
const savedLib = computed(() => Boolean(state.lightbox.item && state.library.saved[state.lightbox.item.id]));

const info = computed(() => {
  const item = state.lightbox.item;
  if (!item) return null;
  const styleLabel = state.styles.find((s) => s.id === item.params?.style)?.label || '';
  const ratioLabel = item.params?.ratio === 'source' ? '原图尺寸' : item.params?.ratio || '—';
  const refined = Boolean(item.params?.refine);
  const prompt = item.prompt || item.params?.prompt || '';
  const negativePrompt = item.negativePrompt || item.params?.negativePrompt || '';
  const modelName = (item.provider || '—').replace(/^[^·]+·\s*/, '');
  const rows = [
    ['名称', fileNameOf(item)],
    ['模式', modeLabelOf(item)],
    ...(refined ? [['方式', '基于已有作品继续修改']] : []),
    ['场景', item.mock ? '模拟构图' : modelName],
    ['画幅', ratioLabel],
    ...(styleLabel && styleLabel !== '保持原样' ? [['风格', styleLabel]] : []),
    item.kind === 'video'
      ? ['规格', `${item.resolution || '—'} · ${item.duration || 0}s`]
      : ['尺寸', `${item.width} × ${item.height}`],
    ['种子', item.params?.seed || '随机'],
  ];
  let template = null;
  const snap = item.params?.template;
  if (snap && typeof snap === 'object') {
    const known = state.templates.find((t) => t.id === snap.id);
    const values = snap.values && typeof snap.values === 'object' ? snap.values : {};
    const entries = Object.entries(values).map(([key, value]) => {
      const field = known?.fields?.find((f) => f.key === key);
      let display;
      if (typeof value === 'boolean') display = value ? '是' : '否';
      else display = String(value ?? '');
      return [field?.label || key, display];
    });
    template = { name: snap.name || snap.id || '模板', version: snap.version || 1, entries };
  }
  return { item, rows, refined, prompt, negativePrompt, template, canRefine: item.kind !== 'video' };
});
</script>

<template>
  <div class="lightbox" :hidden="!state.lightbox.open">
    <div class="lightbox-backdrop" @click="closeLightbox"></div>
    <div class="lightbox-inner" role="dialog" aria-modal="true" aria-label="作品预览">
      <button class="lightbox-close" aria-label="关闭" @click="closeLightbox">
        <svg class="ic"><use href="#i-close" /></svg>
      </button>
      <div class="lightbox-media">
        <MediaView v-if="info" :key="info.item.id" :item="info.item" :large="true" />
      </div>
      <div v-if="info" class="lightbox-side">
        <div class="lightbox-meta">
          <div>
            <div class="meta-title meta-prompt-head">
              <span>提示词</span>
              <button type="button" class="icon-btn" title="复制提示词" aria-label="复制提示词" :disabled="!info.prompt" @click="copyPrompt(info.item)">
                <svg class="ic"><use href="#i-copy" /></svg>
              </button>
            </div>
            <div class="meta-prompt">{{ info.prompt || '无' }}</div>
          </div>
          <div v-if="info.negativePrompt">
            <div class="meta-title meta-prompt-head">
              <span>负向提示词</span>
              <button type="button" class="icon-btn" title="复制负向提示词" aria-label="复制负向提示词" @click="copyPrompt(info.item, 'negativePrompt')">
                <svg class="ic"><use href="#i-copy" /></svg>
              </button>
            </div>
            <div class="meta-prompt">{{ info.negativePrompt }}</div>
          </div>
          <div v-if="info.template" class="meta-template">
            <div class="meta-title">
              <span>作图模板</span>
              <b>{{ info.template.name }} <em>v{{ info.template.version }}</em></b>
            </div>
            <div v-if="info.template.entries.length" class="meta-template-values">
              <div v-for="[k, v] in info.template.entries" :key="k">
                <span>{{ k }}</span><b>{{ v || '（空）' }}</b>
              </div>
            </div>
          </div>
          <div class="meta-list">
            <div v-for="[k, v] in info.rows" :key="k"><span>{{ k }}</span><b>{{ v }}</b></div>
          </div>
        </div>

        <div class="lightbox-actions">
          <button v-if="info.item.kind === 'video' && !info.item.frames?.length" type="button" class="solid" @click="editVideo(info.item)"><svg class="ic"><use href="#i-edit" /></svg>编辑视频</button>
          <button v-if="info.canRefine" type="button" class="solid" @click="openRefine(info.item)">
            <svg class="ic"><use href="#i-edit" /></svg>继续修改这张图
          </button>
          <button type="button" :class="{ solid: !info.canRefine }" @click="downloadItem(info.item)">
            <svg class="ic"><use href="#i-download" /></svg>{{ info.item.kind === 'video' ? '下载视频' : '下载原图' }}
          </button>
          <button v-if="canSaveLib" type="button" :disabled="savingLib || savedLib" @click="saveItemToLibrary(info.item)">
            <svg class="ic"><use :href="savedLib ? '#i-check' : '#i-stack'" /></svg>
            {{ savingLib ? '正在存入素材库…' : savedLib ? '已存入素材库' : '存入素材库' }}
          </button>
          <button v-if="!info.refined" type="button" @click="reuseParams(info.item)">
            <svg class="ic"><use href="#i-refresh" /></svg>用同样参数再来一张
          </button>
          <button v-if="state.lightbox.source === 'history'" type="button" class="danger" @click="deleteLightboxFromHistory">
            <svg class="ic"><use href="#i-trash" /></svg>从历史记录删除
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
