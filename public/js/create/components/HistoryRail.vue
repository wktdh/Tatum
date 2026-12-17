<!-- 右侧历史记录栏 -->
<script setup>
import { state, openRailRecord, removeRecord, clearHistory } from '../state.js';
</script>

<template>
  <aside class="rail">
    <div class="rail-head">
      <h3>历史记录</h3>
      <button class="link-btn" @click="clearHistory">清空</button>
    </div>
    <div class="rail-body">
      <p v-if="!state.rail.items.length" class="rail-empty">生成的作品会自动保存在本机浏览器</p>
      <div
        v-for="entry in state.rail.items"
        :key="entry.id"
        class="rail-item"
        :title="entry.prompt"
        @click="openRailRecord(entry)"
      >
        <img v-if="entry.url" :src="entry.url" alt="" loading="lazy" />
        <span v-else class="ri-placeholder" aria-hidden="true"></span>
        <span class="ri-tag">{{ entry.kind === 'video' ? '视频' : '图片' }}</span>
        <button type="button" class="ri-del" title="删除" @click.stop="removeRecord(entry.id)">
          <svg class="ic"><use href="#i-trash" /></svg>
        </button>
      </div>
    </div>
  </aside>
</template>
