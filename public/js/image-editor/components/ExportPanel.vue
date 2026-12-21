<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: {
    type: Object,
    default: () => ({ format: 'png', quality: 0.92 }),
  },
});
const emit = defineEmits(['update:modelValue']);
const lossy = computed(() => props.modelValue.format === 'jpeg' || props.modelValue.format === 'webp');
const extension = computed(() => props.modelValue.format === 'jpeg' ? 'jpg' : props.modelValue.format);

function update(patch) {
  emit('update:modelValue', { ...props.modelValue, ...patch });
}
</script>

<template>
  <section class="im-export">
    <label class="im-field">
      <span>文件格式</span>
      <select :value="modelValue.format" @change="update({ format: $event.target.value })">
        <option value="png">PNG · 无损</option>
        <option value="jpeg">JPEG · 适合照片与分享</option>
        <option value="webp">WebP · 文件较小</option>
      </select>
    </label>

    <label v-if="lossy" class="im-field">
      <span>图像质量 <b>{{ Math.round((modelValue.quality ?? 0.92) * 100) }}%</b></span>
      <input type="range" min="0.1" max="1" step="0.01" :value="modelValue.quality ?? 0.92" @input="update({ quality: Number($event.target.value) })" />
    </label>

    <p class="im-export-summary">将导出为 <strong>.{{ extension }}</strong>。原始图片保持不变。</p>
  </section>
</template>

<style scoped>
.im-export { display: grid; gap: 15px; }
.im-export h3 { margin: 0; color: var(--text, #14161d); font-size: 15px; font-weight: 650; }
.im-field { min-width: 0; display: grid; gap: 7px; color: var(--muted, #5f6677); font-size: 11px; }
.im-field > span { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.im-field b { color: var(--text, #14161d); font-weight: 500; }
.im-field select { width: 100%; min-height: 38px; padding: 8px 10px; border: 1px solid var(--line-strong, rgba(20,26,45,.17)); border-radius: 5px; background: #fff; color: var(--text, #14161d); font: inherit; font-size: 12px; }
.im-field input[type="range"] { width: 100%; margin: 2px 0; accent-color: var(--accent, #4f8f21); }
.im-export-summary { margin: 0; color: var(--muted, #5f6677); font-size: 11px; line-height: 1.6; }
.im-export-summary strong { color: var(--text, #14161d); font-weight: 600; }
</style>

