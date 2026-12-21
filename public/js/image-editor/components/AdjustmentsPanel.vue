<script setup>
import { computed, useId } from 'vue';

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'edit-start', 'edit-end']);
const controlId = useId();

// Values are neutral at zero. Exposure is measured in stops; the other controls
// use a -100…100 adjustment scale (sharpening only adds detail: 0…100).
const groups = [
  {
    title: '基础调色',
    fields: [
      { key: 'brightness', label: '亮度', min: -100, max: 100, step: 1 },
      { key: 'contrast', label: '对比度', min: -100, max: 100, step: 1 },
      { key: 'saturation', label: '饱和度', min: -100, max: 100, step: 1 },
      { key: 'temperature', label: '色温', min: -100, max: 100, step: 1, low: '冷', high: '暖' },
      { key: 'tint', label: '色调', min: -100, max: 100, step: 1, low: '绿', high: '洋红' },
    ],
  },
  {
    title: '明暗细节',
    fields: [
      { key: 'exposure', label: '曝光', min: -3, max: 3, step: 0.1, unit: 'EV' },
      { key: 'highlights', label: '高光', min: -100, max: 100, step: 1 },
      { key: 'shadows', label: '阴影', min: -100, max: 100, step: 1 },
      { key: 'sharpen', label: '锐化', min: 0, max: 100, step: 1 },
    ],
  },
];
const defaults = Object.fromEntries(groups.flatMap(group => group.fields.map(field => [field.key, 0])));
const values = computed(() => ({ ...defaults, ...props.modelValue }));
const isNeutral = computed(() => Object.keys(defaults).every(key => Number(values.value[key]) === 0));

function update(field, raw) {
  if (raw === '' || props.disabled) return;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return;
  const bounded = Math.min(field.max, Math.max(field.min, numeric));
  const value = Number((Math.round(bounded / field.step) * field.step).toFixed(1));
  if (value === values.value[field.key]) return;
  emit('update:modelValue', { ...values.value, [field.key]: value });
}

function reset() {
  emit('edit-start');
  emit('update:modelValue', { ...values.value, ...defaults });
  emit('edit-end');
}
</script>

<template>
  <div class="ie-adjustments">
    <div class="ie-adjustments-heading">
      <button type="button" :disabled="disabled || isNeutral" @click="reset">重置调整</button>
    </div>

    <fieldset v-for="group in groups" :key="group.title" :disabled="disabled" class="ie-adjustments-group">
      <legend>{{ group.title }}</legend>
      <div v-for="field in group.fields" :key="field.key" class="ie-adjustment">
        <div class="ie-adjustment-heading">
          <label :for="`${controlId}-${field.key}`">{{ field.label }}</label>
          <div class="ie-adjustment-value">
            <input
              type="number"
              :aria-label="`${field.label}数值`"
              :value="values[field.key]"
              :min="field.min"
              :max="field.max"
              :step="field.step"
              @focus="emit('edit-start')"
              @input="update(field, $event.target.value)"
              @blur="emit('edit-end')"
            />
            <span v-if="field.unit">{{ field.unit }}</span>
          </div>
        </div>
        <input
          :id="`${controlId}-${field.key}`"
          type="range"
          :value="values[field.key]"
          :min="field.min"
          :max="field.max"
          :step="field.step"
          @pointerdown="emit('edit-start')"
          @keydown="emit('edit-start')"
          @input="update(field, $event.target.value)"
          @change="emit('edit-end')"
          @pointercancel="emit('edit-end')"
        />
        <div v-if="field.low" class="ie-adjustment-ends" aria-hidden="true">
          <span>{{ field.low }}</span><span>{{ field.high }}</span>
        </div>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.ie-adjustments-heading,
.ie-adjustment-heading,
.ie-adjustment-value,
.ie-adjustment-ends {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ie-adjustments-heading h3 {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 650;
}

.ie-adjustments-heading button {
  padding: 3px 0;
  color: var(--accent);
  font-size: 12px;
}

.ie-adjustments-heading button:disabled {
  color: var(--muted-2);
  cursor: default;
}

.ie-adjustments-group {
  min-width: 0;
  margin: 22px 0 0;
  padding: 0;
  border: 0;
}

.ie-adjustments-group + .ie-adjustments-group {
  padding-top: 18px;
  border-top: 1px solid var(--line);
}

.ie-adjustments-group legend {
  padding: 0;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.ie-adjustment {
  margin-top: 14px;
}

.ie-adjustment-heading label {
  color: var(--text);
  font-size: 12px;
}

.ie-adjustment-value {
  justify-content: flex-end;
  color: var(--muted);
  font-size: 11px;
}

.ie-adjustment-value input {
  box-sizing: border-box;
  width: 65px;
  min-width: 0;
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  padding: 5px 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.ie-adjustment input[type='range'] {
  display: block;
  width: 100%;
  margin: 10px 0 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.ie-adjustment input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.ie-adjustment input:disabled {
  opacity: 0.45;
  cursor: default;
}

.ie-adjustment-ends {
  margin-top: 4px;
  color: var(--muted-2);
  font-size: 10px;
}
</style>

