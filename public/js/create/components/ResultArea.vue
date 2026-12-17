<!-- 结果区：空状态 / 生成中的占位卡 / 已生成的作品卡片 -->
<script setup>
import { nextTick, ref, watch } from 'vue';
import ResultCard from './ResultCard.vue';
import { state, applyDemo } from '../state.js';

const resultsEl = ref(null);

const DEMOS = [
  { label: '东京雨夜', text: '深夜雨后的东京街头，霓虹灯倒映在积水里，35mm 胶片质感' },
  { label: '窗台橘猫', text: '一只橘猫坐在窗台上看雪，暖色台灯，浅景深，摄影级细节' },
  { label: '水墨远山', text: '宋代水墨风格的远山与孤舟，留白构图，宣纸纹理' },
];

watch(
  () => [state.results.length, state.placeholders.length],
  () => {
    nextTick(() => {
      const el = resultsEl.value;
      if (el) el.scrollTop = el.scrollHeight;
    });
  },
  { flush: 'post' }
);
</script>

<template>
  <div ref="resultsEl" class="stage-body results">
    <div v-if="!state.results.length && !state.placeholders.length" class="empty">
      <div class="empty-art">
        <svg class="ic"><use href="#i-image" /></svg>
      </div>
      <h3>从一个画面描述开始</h3>
      <p>在左侧写下你想要的画面，或上传参考图进行改写与动画化。</p>
      <div class="empty-tips">
        <button v-for="d in DEMOS" :key="d.label" class="tip" @click="applyDemo(d.text)">{{ d.label }}</button>
      </div>
    </div>

    <ResultCard v-for="item in state.results" :key="item.id" :item="item" />

    <div v-for="ph in state.placeholders" :key="ph.id" class="placeholder">
      <div class="ph-media" :style="{ aspectRatio: `${ph.w}/${ph.h}` }"></div>
      <div class="ph-body">
        <div class="ph-stage"><span class="ph-pct">{{ ph.pct }}%</span></div>
        <div class="ph-track"><i :style="{ width: `${Math.max(2, ph.pct)}%` }"></i></div>
      </div>
    </div>
  </div>
</template>
