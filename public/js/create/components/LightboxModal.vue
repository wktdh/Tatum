<!-- 作品灯箱：大图/视频预览 + 元信息 + 操作 -->
<script setup>
import { computed } from 'vue';
import MediaView from './MediaView.vue';
import {
  state,
  closeLightbox,
  openRefine,
  downloadItem,
  copyPrompt,
  reuseParams,
  deleteLightboxFromHistory,
  modeLabelOf,
  fileNameOf,
} from '../state.js';

const info = computed(() => {
  const item = state.lightbox.item;
  if (!item) return null;
  const styleLabel = state.styles.find((s) => s.id === item.params?.style)?.label || '';
  const ratioLabel = item.params?.ratio === 'source' ? '原图尺寸' : item.params?.ratio || '—';
  const refined = Boolean(item.params?.refine);
  const seedCfg = item.kind === 'video' ? state.config?.video : state.config?.image;
  const seedRecordOnly = Boolean(item.params?.seed) && seedCfg?.supports?.seed === false;
  const rows = [
    ['名称', fileNameOf(item)],
    ['模式', modeLabelOf(item)],
    ...(refined ? [['方式', '基于已有作品继续修改']] : []),
    ['场景', item.mock ? '模拟构图' : item.provider || '—'],
    ['画幅', ratioLabel],
    ...(styleLabel && styleLabel !== '保持原样' ? [['风格', styleLabel]] : []),
    item.kind === 'video'
      ? ['规格', `${item.resolution || '—'} · ${item.duration || 0}s`]
      : ['尺寸', `${item.width} × ${item.height}`],
    ['种子', item.params?.seed || '随机'],
  ];
  return { item, rows, refined, seedRecordOnly, canRefine: item.kind !== 'video' };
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
            <p class="meta-title">提示词</p>
            <div class="meta-prompt">{{ info.item.prompt || '无' }}</div>
          </div>
          <div v-if="info.item.negativePrompt">
            <p class="meta-title">负向提示词</p>
            <div class="meta-prompt">{{ info.item.negativePrompt }}</div>
          </div>
          <div class="meta-list">
            <div v-for="[k, v] in info.rows" :key="k"><span>{{ k }}</span><b>{{ v }}</b></div>
          </div>
          <p v-if="info.seedRecordOnly" class="meta-note">
            种子是本次生成的记录值。当前模型不支持固定种子，填入相同种子再次生成，画面仍会随机变化。
          </p>
        </div>

        <div class="lightbox-actions">
          <button v-if="info.canRefine" type="button" class="solid" @click="openRefine(info.item)">
            <svg class="ic"><use href="#i-edit" /></svg>继续修改这张图
          </button>
          <button type="button" :class="{ solid: !info.canRefine }" @click="downloadItem(info.item)">
            <svg class="ic"><use href="#i-download" /></svg>下载原图
          </button>
          <button v-if="!info.refined" type="button" @click="reuseParams(info.item)">
            <svg class="ic"><use href="#i-refresh" /></svg>用同样参数再来一张
          </button>
          <button type="button" @click="copyPrompt(info.item)">
            <svg class="ic"><use href="#i-copy" /></svg>复制提示词
          </button>
          <button v-if="state.lightbox.source === 'history'" type="button" class="danger" @click="deleteLightboxFromHistory">
            <svg class="ic"><use href="#i-trash" /></svg>从历史记录删除
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
