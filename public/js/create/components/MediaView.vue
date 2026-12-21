<!-- 媒体展示：图片 / 真实视频 / mock 关键帧播放器（卡片与灯箱共用） -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
  large: { type: Boolean, default: false },
});

const videoEl = ref(null);
const frameIndex = ref(0);
const playing = ref(false);
const largeSrc = ref(props.item.url);
let largeObjectUrl = null;
let timer = null;

async function normalizeLargeImage() {
  largeSrc.value = props.item.url;
  if (!props.large || props.item.kind === 'video') return;
  try {
    const response = await fetch(props.item.url);
    const blob = await response.blob();
    if (!String(blob.type || props.item.mime || '').includes('svg')) return;
    const objectUrl = URL.createObjectURL(blob);
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = reject;
      element.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || image.width;
    canvas.height = image.naturalHeight || image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    largeSrc.value = canvas.toDataURL('image/png');
    URL.revokeObjectURL(objectUrl);
  } catch {
    // Keep the original URL if a remote image cannot be rasterized locally.
  }
}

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
  normalizeLargeImage();
});

watch(() => props.item.url, normalizeLargeImage);

onBeforeUnmount(() => {
  pause();
  if (largeObjectUrl) URL.revokeObjectURL(largeObjectUrl);
});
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

  <img v-else :src="large ? largeSrc : item.url" :alt="item.prompt || '生成作品'" loading="lazy" />
</template>
