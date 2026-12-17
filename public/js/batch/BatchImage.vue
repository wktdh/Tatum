<script setup>
import { ref, watch } from 'vue';

const props = defineProps({
  src: { type: String, required: true },
  alt: { type: String, default: '' },
});
const objectUrl = ref('');
const error = ref('');

// 本地图片接口需要自定义请求头，先取 Blob 再交给 img 展示。
watch(() => props.src, async (src, previous, onCleanup) => {
  const controller = new AbortController();
  let url = '';
  objectUrl.value = '';
  error.value = '';
  onCleanup(() => {
    controller.abort();
    if (url) URL.revokeObjectURL(url);
  });
  try {
    const response = await fetch(src, {
      headers: { 'X-Tatum-Local': '1' },
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || '图片加载失败');
    }
    const blob = await response.blob();
    if (controller.signal.aborted) return;
    url = URL.createObjectURL(blob);
    objectUrl.value = url;
  } catch (err) {
    if (!controller.signal.aborted) error.value = err.message || '图片加载失败';
  }
}, { immediate: true });
</script>

<template>
  <div class="batch-image" :aria-busy="!objectUrl && !error">
    <span v-if="error" class="batch-image-message" role="status">{{ error }}</span>
    <img v-else-if="objectUrl" :src="objectUrl" :alt="alt" decoding="async" @error="error = '图片无法显示'" />
    <span v-else class="batch-image-message" role="status">加载图片…</span>
  </div>
</template>
