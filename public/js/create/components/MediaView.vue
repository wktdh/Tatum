<!-- 媒体展示：图片 / 真实视频 / mock 关键帧播放器（卡片与灯箱共用） -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
  large: { type: Boolean, default: false },
});

const videoEl = ref(null);
const frameIndex = ref(0);
const playing = ref(false);
let timer = null;

const isFrames = computed(
  () => props.item.kind === 'video' && Array.isArray(props.item.frames) && props.item.frames.length > 0
);

const step = computed(() => {
  const count = props.item.frames?.length || 1;
  return Math.max(100, ((props.item.duration || 5) * 1000) / count / 2);
});

function play() {
  if (!isFrames.value || timer) return;
  timer = setInterval(() => {
    const frames = props.item.frames || [];
    if (!frames.length) return;
    frameIndex.value = (frameIndex.value + 1) % frames.length;
  }, step.value);
  playing.value = true;
}

function pause() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  playing.value = false;
}

function toggle() {
  if (timer) pause();
  else play();
}

function onVideoEnter() {
  if (props.large) return;
  videoEl.value?.play?.().catch(() => {});
}

function onVideoLeave() {
  if (props.large) return;
  const el = videoEl.value;
  if (!el) return;
  el.pause();
  el.currentTime = 0;
}

onMounted(() => {
  if (isFrames.value && props.large) play();
});

onBeforeUnmount(pause);
</script>

<template>
  <div
    v-if="isFrames"
    class="mock-player"
    :data-playing="playing ? '1' : ''"
    @mouseenter="play"
    @mouseleave="pause"
  >
    <img :src="item.frames[frameIndex] || item.frames[0]" :alt="item.prompt || '视频预览'" loading="lazy" />
    <button type="button" class="play-btn" @click.stop="toggle">
      <svg class="ic"><use href="#i-play" /></svg>
    </button>
  </div>

  <video
    v-else-if="item.kind === 'video' && item.url"
    ref="videoEl"
    :src="item.url"
    muted
    loop
    playsinline
    :controls="large"
    preload="metadata"
    :poster="item.poster || undefined"
    :autoplay="large"
    @mouseenter="onVideoEnter"
    @mouseleave="onVideoLeave"
  ></video>

  <img v-else :src="item.url" :alt="item.prompt || '生成作品'" loading="lazy" />
</template>
