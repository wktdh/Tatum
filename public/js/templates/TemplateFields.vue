<!-- 通用模板动态字段表单：按模板 fields 渲染输入控件，v-model:values 输出字段值（创作页/批量页复用） -->
<script setup>
import { TEMPLATE_TEXT_MAX, templateFieldDefault } from './fields.js';

const props = defineProps({
  fields: { type: Array, default: () => [] },
  values: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['update:values']);

function valueOf(field) {
  const raw = props.values?.[field.key];
  if (raw === undefined || raw === null) return templateFieldDefault(field);
  return raw;
}

function setValue(field, value) {
  emit('update:values', { ...(props.values || {}), [field.key]: value });
}

function sliderFill(field) {
  const min = Number(field.min);
  const max = Number(field.max);
  const value = Number(valueOf(field));
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return '50%';
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return `${Math.round(pct)}%`;
}
</script>

<template>
  <div v-if="fields.length" class="tpl-fields">
    <div v-for="f in fields" :key="f.key" class="field tpl-field">
      <div class="field-head">
        <span class="field-label">
          {{ f.label }}<span v-if="f.required" class="tag">必填</span>
        </span>
        <span v-if="f.type === 'slider'" class="field-note">
          {{ f.min }}–{{ f.max }}
        </span>
      </div>

      <template v-if="f.type === 'text'">
        <input
          type="text"
          :name="`tpl-${f.key}`"
          :value="valueOf(f)"
          :maxlength="TEMPLATE_TEXT_MAX.text"
          :placeholder="f.placeholder || ''"
          :aria-label="f.label"
          @input="setValue(f, $event.target.value)"
        />
      </template>

      <template v-else-if="f.type === 'textarea'">
        <textarea
          class="tpl-textarea"
          :name="`tpl-${f.key}`"
          rows="2"
          :value="valueOf(f)"
          :maxlength="TEMPLATE_TEXT_MAX.textarea"
          :placeholder="f.placeholder || ''"
          :aria-label="f.label"
          @input="setValue(f, $event.target.value)"
        ></textarea>
      </template>

      <template v-else-if="f.type === 'select'">
        <div class="select-wrap">
          <select :name="`tpl-${f.key}`" :value="valueOf(f)" :aria-label="f.label" @change="setValue(f, $event.target.value)">
            <option v-if="!f.required || !valueOf(f)" value="">{{ f.placeholder || '请选择' }}</option>
            <option v-for="opt in f.options || []" :key="opt" :value="opt">{{ opt }}</option>
          </select>
          <svg class="ic"><use href="#i-chevron" /></svg>
        </div>
      </template>

      <template v-else-if="f.type === 'slider'">
        <div class="slider-row">
          <input
            type="range"
            :name="`tpl-${f.key}`"
            :min="f.min"
            :max="f.max"
            :step="f.step || 1"
            :value="Number(valueOf(f))"
            :style="{ '--fill': sliderFill(f) }"
            :aria-label="f.label"
            @input="setValue(f, Number($event.target.value))"
          />
          <span class="slider-value">{{ valueOf(f) }}</span>
        </div>
      </template>

      <template v-else-if="f.type === 'toggle'">
        <label class="toggle-row tpl-toggle-row">
          <input
            type="checkbox"
            :name="`tpl-${f.key}`"
            :checked="Boolean(valueOf(f))"
            @change="setValue(f, $event.target.checked)"
          />
          <span class="toggle-text">{{ f.placeholder || f.label }}</span>
        </label>
      </template>

      <span v-if="f.help" class="field-tip">{{ f.help }}</span>
    </div>
  </div>
</template>

<style scoped>
.tpl-fields {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tpl-textarea {
  min-height: 56px;
  font-size: 12.5px;
}
.tpl-toggle-row {
  padding: 8px 10px;
}
.tpl-toggle-row .toggle-text {
  font-size: 12px;
  color: var(--muted);
}
</style>
