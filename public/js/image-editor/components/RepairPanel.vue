<script setup>
const props = defineProps({
  mode: { type: String, default: "brush" },
  brushSize: { type: Number, default: 64 },
  hasSample: { type: Boolean, default: false },
  hasSelection: { type: Boolean, default: false },
  picking: { type: Boolean, default: false },
  hasRepairs: { type: Boolean, default: false },
});
const emit = defineEmits([
  "update:mode",
  "update:brushSize",
  "apply-fill",
  "clear",
  "pick",
]);
</script>

<template>
  <section class="ie-controls">
    <button
      class="ie-button"
      :class="{ 'ie-selected': picking }"
      :aria-pressed="picking"
      @click="emit('pick')"
    >
      {{ picking ? "请点击图片中的干净区域" : "设置取样点" }}
    </button>
    <div class="ie-repair-modes">
      <button
        class="ie-button"
        :class="{ 'ie-selected': mode === 'brush' }"
        @click="emit('update:mode', 'brush')"
      >
        修复笔刷
      </button>
      <button
        class="ie-button"
        :class="{ 'ie-selected': mode === 'fill' }"
        @click="emit('update:mode', 'fill')"
      >
        取样填补
      </button>
    </div>
    <label v-if="mode === 'brush'" class="ie-field">
      <span
        >笔刷大小 <b>{{ brushSize }} px</b></span
      >
      <input
        type="range"
        min="8"
        max="300"
        step="1"
        :value="brushSize"
        @input="emit('update:brushSize', Number($event.target.value))"
      />
    </label>
    <p class="ie-repair-status" role="status">
      {{
        hasSample ? "已取样，可在图片上操作" : "尚未取样：请选择一处干净区域"
      }}
    </p>
    <button
      v-if="mode === 'fill'"
      class="ie-button ie-primary"
      :disabled="!hasSelection || !hasSample"
      @click="emit('apply-fill')"
    >
      填补选区
    </button>
    <button class="ie-button" :disabled="!hasRepairs" @click="emit('clear')">
      清除修复内容
    </button>
  </section>
</template>

<style scoped>
.ie-repair-modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.ie-selected {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}
.ie-repair-status {
  margin: 0;
  padding: 10px;
  border-radius: 5px;
  background: var(--surface-3);
  color: var(--muted);
  font-size: 11px;
}
.ie-field input[type="range"] {
  width: 100%;
  accent-color: var(--accent);
}
.ie-field b {
  font-weight: 600;
  color: var(--text);
}
</style>

