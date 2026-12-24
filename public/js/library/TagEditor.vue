<!-- 素材标签编辑器：标签胶囊 + 输入框（回车/逗号添加）+ 已有标签候选；供编辑弹窗与批量加标签复用 -->
<script setup>
import { computed, ref } from 'vue';
import {
  LIBRARY_MAX_TAGS,
  LIBRARY_TAG_MAX_LEN,
  cleanTag,
  mergeTags,
  parseTagInput,
  validateTags,
} from '../library-tags.js';

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  suggestions: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  placeholder: { type: String, default: '输入标签后回车或逗号添加' },
});
const emit = defineEmits(['update:modelValue']);

const input = ref('');
const error = ref('');
const tags = computed(() => (Array.isArray(props.modelValue) ? props.modelValue : []));

const suggestionList = computed(() => {
  const have = new Set(tags.value.map((t) => String(t).toLowerCase()));
  const needle = cleanTag(input.value).toLowerCase();
  return props.suggestions
    .filter((t) => {
      const key = String(t).toLowerCase();
      return !have.has(key) && (!needle || key.includes(needle));
    })
    .slice(0, 8);
});

function updateTags(next) {
  emit('update:modelValue', next);
}

/** 提交输入框中的待添加文本；校验失败时保留输入并展示错误，返回 false */
function commit() {
  if (props.disabled) return true;
  const pending = parseTagInput(input.value);
  if (!pending.length) {
    error.value = '';
    input.value = '';
    return true;
  }
  const merged = mergeTags(tags.value, pending);
  const message = validateTags(merged);
  if (message) {
    error.value = message;
    return false;
  }
  error.value = '';
  input.value = '';
  updateTags(merged);
  return true;
}

function addSuggestion(tag) {
  if (props.disabled) return;
  const merged = mergeTags(tags.value, [tag]);
  const message = validateTags(merged);
  if (message) {
    error.value = message;
    return;
  }
  error.value = '';
  updateTags(merged);
}

function removeTag(tag) {
  if (props.disabled) return;
  error.value = '';
  updateTags(tags.value.filter((t) => t !== tag));
}

function onKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === '、') {
    e.preventDefault();
    commit();
    return;
  }
  if (e.key === 'Backspace' && !input.value && tags.value.length) {
    removeTag(tags.value[tags.value.length - 1]);
  }
}

defineExpose({ commit });
</script>

<template>
  <div class="tag-editor-wrap">
    <div class="tag-editor" :class="{ 'is-disabled': disabled }">
      <span v-for="tag in tags" :key="tag" class="tag-chip">
        <span class="tag-hash">#</span>{{ tag }}
        <button
          type="button"
          class="tag-remove"
          :disabled="disabled"
          :aria-label="`移除标签 ${tag}`"
          title="移除标签"
          @click="removeTag(tag)"
        >
          ×
        </button>
      </span>
      <input
        v-model="input"
        type="text"
        class="tag-input"
        maxlength="48"
        :disabled="disabled"
        :placeholder="tags.length ? '继续添加…' : placeholder"
        aria-label="添加标签"
        @keydown="onKeydown"
        @blur="commit"
      />
    </div>
    <div v-if="!disabled && suggestionList.length" class="tag-suggest">
      <span class="tag-suggest-label">已有标签</span>
      <button
        v-for="s in suggestionList"
        :key="s"
        type="button"
        class="tag-chip is-suggest"
        :title="`添加标签「${s}」`"
        @mousedown.prevent
        @click="addSuggestion(s)"
      >
        <span class="tag-hash">#</span>{{ s }}
      </button>
    </div>
    <p v-if="error" class="tag-error" role="alert">{{ error }}</p>
    <small class="tag-hint">
      已添加 {{ tags.length }}/{{ LIBRARY_MAX_TAGS }} 个标签，单个标签最多 {{ LIBRARY_TAG_MAX_LEN }} 字；回车或逗号确认，退格删除最后一个
    </small>
  </div>
</template>

<style scoped>
.tag-editor-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tag-editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 5px 8px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  background: #fff;
  box-sizing: border-box;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.tag-editor:focus-within {
  border-color: rgba(79, 143, 33, 0.55);
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.tag-editor.is-disabled {
  background: #f7f8fb;
  opacity: 0.7;
}
.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  max-width: 100%;
  height: 24px;
  padding: 0 7px;
  border: 1px solid #dceccb;
  border-radius: 999px;
  background: #f2f8ea;
  color: #3c6f15;
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}
.tag-hash {
  opacity: 0.65;
  margin-right: 1px;
}
.tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: 2px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #5d8532;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.tag-remove:hover:not(:disabled) {
  background: rgba(79, 143, 33, 0.16);
  color: #2f5a10;
}
.tag-remove:disabled {
  cursor: default;
}
.tag-input {
  flex: 1 1 110px;
  min-width: 90px;
  height: 26px;
  padding: 0 4px;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: #1f2430;
}
.tag-input::placeholder {
  color: #a3a9b8;
}
.tag-suggest {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.tag-suggest-label {
  font-size: 11px;
  color: #8a90a2;
  margin-right: 2px;
}
.tag-chip.is-suggest {
  border-style: dashed;
  border-color: #cdd6c0;
  background: #fafcf7;
  color: #557536;
  cursor: pointer;
}
.tag-chip.is-suggest:hover {
  border-color: rgba(79, 143, 33, 0.5);
  background: #f0f7e6;
  color: #3c6f15;
}
.tag-error {
  margin: 0;
  padding: 7px 10px;
  border-radius: 8px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37;
  font-size: 12px;
  line-height: 1.5;
}
.tag-hint {
  font-size: 11px;
  line-height: 1.6;
  color: #8a90a2;
}
</style>
