<!-- 局部重绘（AI 重绘）右侧面板：蒙版画笔/橡皮、修改描述、生成参数、进度与变体缩略图 -->
<script setup>
import { computed } from "vue";

const props = defineProps({
  mode: { type: String, default: "brush" }, // brush | erase
  brushSize: { type: Number, default: 80 },
  hasMask: { type: Boolean, default: false },
  canUndo: { type: Boolean, default: false },
  prompt: { type: String, default: "" },
  count: { type: Number, default: 1 },
  feather: { type: Number, default: 8 },
  preserveOutside: { type: Boolean, default: true },
  busy: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  stage: { type: String, default: "" },
  progress: { type: Number, default: 0 },
  variants: { type: Array, default: () => [] },
  selected: { type: Number, default: 0 },
  applying: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
  error: { type: String, default: "" },
});
const emit = defineEmits([
  "update:mode",
  "update:brushSize",
  "update:prompt",
  "update:count",
  "update:feather",
  "update:preserveOutside",
  "undo-stroke",
  "clear-mask",
  "submit",
  "select-variant",
  "apply",
  "save-library",
]);

const progressValue = computed(() =>
  Math.max(0, Math.min(100, Math.round(Number(props.progress) || 0))),
);
const canSubmit = computed(
  () =>
    !props.disabled &&
    !props.busy &&
    props.hasMask &&
    props.prompt.trim().length > 0,
);
const statusText = computed(() => {
  if (props.busy) return props.stage || "正在重绘…";
  return props.hasMask
    ? "已涂抹重绘区域，可继续调整或开始重绘"
    : "尚未涂抹：在图片上涂抹需要重绘的区域";
});
const countOptions = [1, 2, 3, 4];
</script>

<template>
  <section class="ie-controls ie-inpaint">
    <p class="ie-help">
      在画布上涂抹需要修改的区域，红色高亮即重绘范围；选区外像素会保持不变。
    </p>
    <div class="ie-inpaint-modes">
      <button
        class="ie-button"
        :class="{ 'ie-selected': mode === 'brush' }"
        :disabled="disabled || busy"
        @click="emit('update:mode', 'brush')"
      >
        画笔
      </button>
      <button
        class="ie-button"
        :class="{ 'ie-selected': mode === 'erase' }"
        :disabled="disabled || busy"
        @click="emit('update:mode', 'erase')"
      >
        橡皮擦
      </button>
    </div>
    <label class="ie-field">
      <span
        >{{ mode === "erase" ? "橡皮大小" : "画笔大小" }}
        <b>{{ brushSize }} px</b></span
      >
      <input
        type="range"
        min="8"
        max="320"
        step="1"
        :value="brushSize"
        :disabled="disabled"
        @input="emit('update:brushSize', Number($event.target.value))"
      />
    </label>
    <div class="ie-inpaint-actions">
      <button
        class="ie-button"
        :disabled="disabled || busy || !canUndo"
        @click="emit('undo-stroke')"
      >
        撤销笔画
      </button>
      <button
        class="ie-button"
        :disabled="disabled || busy || !hasMask"
        @click="emit('clear-mask')"
      >
        清空选区
      </button>
    </div>
    <p class="ie-inpaint-status" role="status">{{ statusText }}</p>
    <label class="ie-field">
      <span>修改描述（必填）</span>
      <textarea
        rows="4"
        maxlength="4000"
        :value="prompt"
        :disabled="disabled || busy"
        placeholder="例如：把花瓶换成玻璃花瓶，保留原有光线方向与桌面倒影"
        @input="emit('update:prompt', $event.target.value)"
      ></textarea>
    </label>
    <div class="ie-inpaint-row">
      <label class="ie-field">
        <span>生成数量</span>
        <select
          :value="count"
          :disabled="disabled || busy"
          @change="emit('update:count', Number($event.target.value))"
        >
          <option v-for="n in countOptions" :key="n" :value="n">
            {{ n }} 张
          </option>
        </select>
      </label>
      <label class="ie-field">
        <span>边缘羽化 <b>{{ feather }} px</b></span>
        <input
          type="range"
          min="0"
          max="32"
          step="1"
          :value="feather"
          :disabled="disabled || busy"
          @input="emit('update:feather', Number($event.target.value))"
        />
      </label>
    </div>
    <label class="ie-inpaint-check">
      <input
        type="checkbox"
        :checked="preserveOutside"
        :disabled="disabled || busy"
        @change="emit('update:preserveOutside', $event.target.checked)"
      />
      <span>保留选区外像素（推荐）</span>
    </label>
    <button
      class="ie-button ie-primary"
      :disabled="!canSubmit"
      @click="emit('submit')"
    >
      {{ busy ? "正在重绘…" : "开始重绘" }}
    </button>
    <div v-if="busy" class="ie-inpaint-progress">
      <div class="ie-inpaint-progress-head">
        <span>{{ stage || "正在重绘…" }}</span>
        <b>{{ progressValue }}%</b>
      </div>
      <div class="ie-inpaint-progress-track">
        <i :style="{ width: `${progressValue}%` }"></i>
      </div>
    </div>
    <p v-if="error" class="ie-inpaint-error" role="alert">{{ error }}</p>
    <div v-if="variants.length" class="ie-inpaint-results">
      <h3>
        重绘结果
        <small>点击缩略图选择</small>
      </h3>
      <div class="ie-inpaint-variants">
        <button
          v-for="(item, index) in variants"
          :key="index"
          type="button"
          class="ie-inpaint-variant"
          :class="{ selected: index === selected }"
          :aria-pressed="index === selected"
          @click="emit('select-variant', index)"
        >
          <img :src="item.dataUrl" :alt="`重绘结果 ${index + 1}`" />
          <span>#{{ index + 1 }}</span>
        </button>
      </div>
      <div class="ie-inpaint-result-actions">
        <button
          type="button"
          class="ie-button ie-primary"
          :disabled="disabled || busy || applying"
          @click="emit('apply')"
        >
          {{ applying ? "正在应用…" : "应用到画布" }}
        </button>
        <button
          type="button"
          class="ie-button"
          :disabled="disabled || busy || saving"
          @click="emit('save-library')"
        >
          {{ saving ? "正在存入…" : "存入素材库" }}
        </button>
      </div>
      <p class="ie-inpaint-hint">
        应用到画布会替换当前底图，可撤销或重做；存入素材库只保存选中的这一张。
      </p>
    </div>
  </section>
</template>

<style scoped>
.ie-inpaint-modes,
.ie-inpaint-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.ie-selected {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}
.ie-inpaint-status {
  margin: 0;
  padding: 10px;
  border-radius: 5px;
  background: var(--surface-3);
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}
.ie-field textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 92px;
  padding: 8px 9px;
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  background: white;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  line-height: 1.55;
  resize: vertical;
}
.ie-field input[type="range"] {
  width: 100%;
  accent-color: var(--accent);
}
.ie-field b {
  font-weight: 600;
  color: var(--text);
}
.ie-inpaint-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}
.ie-inpaint-check {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.ie-inpaint-check input {
  margin: 0;
  accent-color: var(--accent);
}
.ie-inpaint-progress {
  display: grid;
  gap: 6px;
}
.ie-inpaint-progress-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--muted);
  font-size: 11px;
}
.ie-inpaint-progress-head b {
  color: var(--text);
  font-weight: 600;
}
.ie-inpaint-progress-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-3);
}
.ie-inpaint-progress-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.2s ease;
}
.ie-inpaint-error {
  margin: 0;
  padding: 9px 10px;
  border: 1px solid #f2a3ab;
  border-radius: 5px;
  background: #fff0f1;
  color: var(--danger);
  font-size: 11px;
  line-height: 1.5;
}
.ie-inpaint-results {
  display: grid;
  gap: 9px;
}
.ie-inpaint-results h3 {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
}
.ie-inpaint-results h3 small {
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 400;
}
.ie-inpaint-variants {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.ie-inpaint-variant {
  position: relative;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  background: white;
  cursor: pointer;
}
.ie-inpaint-variant img {
  display: block;
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
}
.ie-inpaint-variant span {
  position: absolute;
  top: 5px;
  left: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: #111a;
  color: white;
  font-size: 10px;
  line-height: 1.6;
}
.ie-inpaint-variant.selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.ie-inpaint-result-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.ie-inpaint-hint {
  margin: 0;
  color: var(--muted);
  font-size: 10.5px;
  line-height: 1.5;
}
</style>
