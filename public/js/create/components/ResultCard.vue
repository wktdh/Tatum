<!-- 结果卡片：媒体 + 操作按钮 + 底部元信息 -->
<script setup>
import { computed } from 'vue';
import MediaView from './MediaView.vue';
import {
  state,
  openLightbox,
  openRefine,
  downloadItem,
  copyPrompt,
  editVideo,
  canSaveToLibrary,
  saveItemToLibrary,
} from '../state.js';

const props = defineProps({
  item: { type: Object, required: true },
});

const refined = computed(() => Boolean(props.item.params?.refine));
const canSave = computed(() => canSaveToLibrary(props.item));
const savingToLibrary = computed(() => Boolean(state.library.saving[props.item.id]));
const savedToLibrary = computed(() => Boolean(state.library.saved[props.item.id]));
const sizeLabel = computed(() =>
  props.item.kind === 'video'
    ? `${props.item.resolution || '视频'} · ${props.item.duration}s`
    : `${props.item.width}×${props.item.height}`
);
</script>

<template>
  <article class="card" :data-id="item.id">
    <div class="card-media" :style="{ aspectRatio: `${item.width} / ${item.height}` }" @click="openLightbox(item, 'session')">
      <MediaView :item="item" />
      <div class="card-actions" @click.stop>
        <button v-if="item.kind === 'video' && !item.frames?.length" type="button" title="编辑视频" @click="editVideo(item)"><svg class="ic"><use href="#i-edit" /></svg></button>
        <button v-if="item.kind !== 'video'" type="button" title="继续修改这张图" @click="openRefine(item)">
          <svg class="ic"><use href="#i-edit" /></svg>
        </button>
        <button
          v-if="canSave"
          type="button"
          :title="savingToLibrary ? '正在存入素材库…' : savedToLibrary ? '已存入素材库' : '存入素材库'"
          :aria-label="savedToLibrary ? '已存入素材库' : '存入素材库'"
          :disabled="savingToLibrary || savedToLibrary"
          :class="{ 'is-done': savedToLibrary }"
          @click="saveItemToLibrary(item)"
        >
          <svg class="ic"><use :href="savedToLibrary ? '#i-check' : '#i-stack'" /></svg>
        </button>
        <button type="button" title="下载" @click="downloadItem(item)">
          <svg class="ic"><use href="#i-download" /></svg>
        </button>
        <button type="button" title="复制提示词" @click="copyPrompt(item)">
          <svg class="ic"><use href="#i-copy" /></svg>
        </button>
      </div>
      <span v-if="item.mock" class="badge-mock">MOCK</span>
    </div>
    <div class="card-meta">
      <span v-if="refined" class="meta-tag" title="基于已有作品继续修改">修改</span>
      <span>{{ sizeLabel }}</span><i class="sep"></i>
      <span class="prompt-text">{{ item.prompt || '无提示词' }}</span>
    </div>
  </article>
</template>
