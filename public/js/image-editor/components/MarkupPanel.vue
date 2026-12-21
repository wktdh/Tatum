<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  selectedIndex: { type: Number, default: -1 },
});
const emit = defineEmits(['update:modelValue', 'select']);

const selected = computed(() => props.modelValue[props.selectedIndex] || null);
const COLOR_SWATCHES = ['#ffffff', '#14161d', '#4f8f21', '#e5484d', '#f5a623', '#3182ce'];

function updateSelected(patch) {
  if (!selected.value) return;
  const next = props.modelValue.map((item, index) => index === props.selectedIndex ? { ...item, ...patch } : item);
  emit('update:modelValue', next);
}

function addAnnotation(type) {
  const defaults = type === 'text'
    ? { type, text: '输入文字', x: 0.25, y: 0.4, width: 0.5, height: 0.16, fontSize: 36, color: '#ffffff', opacity: 1 }
    : { type, x: 0.35, y: 0.35, width: 0.3, height: 0.3, color: '#4f8f21', opacity: 1 };
  const next = [...props.modelValue, defaults];
  emit('update:modelValue', next);
  emit('select', next.length - 1);
}

function removeSelected() {
  if (!selected.value) return;
  const next = props.modelValue.filter((_, index) => index !== props.selectedIndex);
  emit('update:modelValue', next);
  emit('select', Math.min(props.selectedIndex, next.length - 1));
}
</script>

<template>
  <section class="im-markup">

    <div class="im-markup-add">
      <button type="button" class="im-button im-button-primary" @click="addAnnotation('text')">＋ 文字</button>
      <button type="button" class="im-button" @click="addAnnotation('arrow')">↗ 箭头</button>
      <button type="button" class="im-button" @click="addAnnotation('rect')">□ 矩形</button>
      <button type="button" class="im-button" @click="addAnnotation('circle')">○ 圆形</button>
    </div>

    <div v-if="modelValue.length" class="im-markup-list" aria-label="标注列表">
      <button
        v-for="(item, index) in modelValue"
        :key="item.id || index"
        type="button"
        class="im-markup-row"
        :class="{ active: index === selectedIndex }"
        @click="emit('select', index)"
      >
        <span class="im-markup-kind">{{ { text: 'T', arrow: '↗', rect: '□', circle: '○' }[item.type] || '□' }}</span>
        <span class="im-markup-label">{{ item.type === 'text' ? item.text || '文字' : { arrow: '箭头', rect: '矩形', circle: '圆形' }[item.type] || '标注' }}</span>
        <small>{{ index + 1 }}</small>
      </button>
    </div>

    <div v-if="selected" class="im-markup-edit">
      <div class="im-panel-title">
        <h4>{{ selected.type === 'text' ? '编辑文字' : '编辑标注' }}</h4>
        <button type="button" class="im-text-button im-danger" @click="removeSelected">删除</button>
      </div>

      <label v-if="selected.type === 'text'" class="im-field">
        <span>文字内容</span>
        <textarea :value="selected.text" rows="3" maxlength="500" placeholder="输入文字" @input="updateSelected({ text: $event.target.value })" />
      </label>

      <label v-if="selected.type === 'text'" class="im-field">
        <span>字号 <b>{{ selected.fontSize || 36 }} px</b></span>
        <input type="range" min="8" max="240" :value="selected.fontSize || 36" @input="updateSelected({ fontSize: Number($event.target.value) })" />
      </label>

      <div class="im-field">
        <span>颜色</span>
        <div class="im-colors">
          <button
            v-for="color in COLOR_SWATCHES"
            :key="color"
            type="button"
            class="im-color-swatch"
            :class="{ selected: (selected.color || '#4f8f21').toLowerCase() === color }"
            :style="{ backgroundColor: color }"
            :aria-label="`颜色 ${color}`"
            @click="updateSelected({ color })"
          />
          <input class="im-color-input" type="color" :value="selected.color || '#4f8f21'" aria-label="自定义颜色" @input="updateSelected({ color: $event.target.value })" />
        </div>
      </div>

      <label class="im-field">
        <span>不透明度 <b>{{ Math.round((selected.opacity ?? 1) * 100) }}%</b></span>
        <input type="range" min="0.1" max="1" step="0.05" :value="selected.opacity ?? 1" @input="updateSelected({ opacity: Number($event.target.value) })" />
      </label>

      <label v-if="selected.type !== 'text'" class="im-field">
        <span>宽度 <b>{{ Math.round((selected.width ?? 0.3) * 100) }}%</b></span>
        <input type="range" min="0.05" max="1" step="0.01" :value="selected.width ?? 0.3" @input="updateSelected({ width: Number($event.target.value) })" />
      </label>

      <label v-if="selected.type !== 'text'" class="im-field">
        <span>高度 <b>{{ Math.round((selected.height ?? 0.3) * 100) }}%</b></span>
        <input type="range" min="0.05" max="1" step="0.01" :value="selected.height ?? 0.3" @input="updateSelected({ height: Number($event.target.value) })" />
      </label>

    </div>

    <div v-else class="im-markup-empty">尚未添加文字或标注</div>
  </section>
</template>

<style scoped>
.im-markup { display: flex; flex-direction: column; gap: 14px; }
.im-markup h3 { margin: 0; color: var(--text, #14161d); font-size: 15px; font-weight: 650; }
.im-help { margin: 0; color: var(--muted, #5f6677); font-size: 12px; line-height: 1.65; }
.im-markup-add { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.im-button { min-height: 36px; padding: 7px 10px; border: 1px solid var(--line-strong, rgba(20,26,45,.17)); border-radius: 5px; background: var(--surface, #fff); color: var(--text, #14161d); font: inherit; font-size: 12px; cursor: pointer; }
.im-button:hover { background: var(--surface-3, #f3f5f9); }
.im-button-primary { border-color: var(--accent, #4f8f21); background: var(--accent, #4f8f21); color: #fff; }
.im-button-primary:hover { background: #427c19; }
.im-markup-list { display: grid; gap: 5px; max-height: 190px; overflow: auto; }
.im-markup-row { width: 100%; display: flex; gap: 9px; align-items: center; text-align: left; padding: 8px 9px; border: 1px solid transparent; border-radius: 5px; background: var(--surface-3, #f3f5f9); color: var(--text, #14161d); cursor: pointer; }
.im-markup-row.active { border-color: var(--accent, #4f8f21); background: var(--accent-soft, rgba(111,174,47,.12)); }
.im-markup-kind { display: grid; place-items: center; width: 23px; height: 23px; flex: 0 0 auto; border-radius: 5px; background: var(--surface, #fff); color: var(--accent, #4f8f21); font-size: 14px; }
.im-markup-label { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.im-markup-row small { color: var(--muted-2, #8d94a4); font-size: 10px; }
.im-markup-edit { display: grid; gap: 13px; padding: 12px; border: 1px solid var(--line, rgba(20,26,45,.085)); border-radius: 5px; background: #fafbfc; }
.im-panel-title { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.im-panel-title h4 { margin: 0; font-size: 12px; font-weight: 650; }
.im-text-button { padding: 3px 5px; color: var(--muted, #5f6677); background: transparent; font: inherit; font-size: 11px; cursor: pointer; }
.im-danger { color: var(--danger, #d92f42); }
.im-field { min-width: 0; display: grid; gap: 7px; color: var(--muted, #5f6677); font-size: 11px; }
.im-field > span { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.im-field b { color: var(--text, #14161d); font-weight: 500; }
.im-field textarea { width: 100%; min-height: 70px; resize: vertical; border: 1px solid var(--line-strong, rgba(20,26,45,.17)); border-radius: 5px; padding: 9px; background: #fff; color: var(--text, #14161d); font: inherit; font-size: 12px; }
.im-field input[type="range"] { width: 100%; margin: 2px 0; accent-color: var(--accent, #4f8f21); }
.im-colors { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.im-color-swatch { width: 22px; height: 22px; padding: 0; border: 2px solid #fff; border-radius: 5px; box-shadow: 0 0 0 1px var(--line-strong, rgba(20,26,45,.17)); cursor: pointer; }
.im-color-swatch.selected { box-shadow: 0 0 0 2px var(--accent, #4f8f21); }
.im-color-input { width: 26px; height: 26px; padding: 2px; border: 1px solid var(--line-strong, rgba(20,26,45,.17)); border-radius: 5px; background: #fff; cursor: pointer; }
.im-markup-empty { padding: 18px 10px; border: 1px dashed var(--line-strong, rgba(20,26,45,.17)); border-radius: 5px; color: var(--muted-2, #8d94a4); text-align: center; font-size: 12px; }
</style>

