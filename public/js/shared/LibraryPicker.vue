<!-- 素材库选择弹窗：按类型（图片 / 视频）浏览本机素材库，支持选择后交给调用方处理 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  fetchLibrary,
  formatBytes,
  formatDuration,
  libraryMediaUrl,
  libraryThumbUrl,
} from '../library-api.js';
import { libraryItemMatches } from '../library-tags.js';
import { libraryParamsBadge, libraryParamsPrompt } from '../library-params.js';

const props = defineProps({
  kind: { type: String, default: 'image' }, // image | video
  multiple: { type: Boolean, default: true },
  max: { type: Number, default: 0 }, // 0 = 不限
  title: { type: String, default: '' },
  initial: { type: Array, default: () => [] }, // 首次加载后预选中的素材 ID
});
const emit = defineEmits(['close', 'confirm']);

const items = ref([]);
const loading = ref(false);
const error = ref('');
const keyword = ref('');
const activeTag = ref('');
const selected = ref([]);
const pickNotice = ref('');
const thumbFailed = reactive({});

const kindLabel = computed(() => (props.kind === 'video' ? '视频' : '图片'));
const heading = computed(() => props.title || `从素材库选择${kindLabel.value}`);
const limit = computed(() => (props.max > 0 ? props.max : Infinity));

// 标签筛选项（按当前类型汇总，次数多的在前）；切换类型或刷新后自动清除已失效的标签
const tagList = computed(() => {
  const map = new Map();
  for (const it of items.value) {
    for (const raw of it.tags || []) {
      const name = String(raw);
      const key = name.toLowerCase();
      let entry = map.get(key);
      if (!entry) {
        entry = { name, key, count: 0 };
        map.set(key, entry);
      }
      entry.count += 1;
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
});
watch(tagList, (list) => {
  if (!activeTag.value) return;
  const key = activeTag.value.toLowerCase();
  if (!list.some((t) => t.key === key)) activeTag.value = '';
});

const filterHint = computed(() => {
  const parts = [];
  if (keyword.value.trim()) parts.push(`「${keyword.value.trim()}」`);
  if (activeTag.value) parts.push(`标签「#${activeTag.value}」`);
  return parts.join(' + ');
});
const filtered = computed(() =>
  items.value.filter((it) => libraryItemMatches(it, { keyword: keyword.value, tag: activeTag.value }))
);
const selectedItems = computed(() =>
  selected.value.map((id) => items.value.find((it) => it.id === id)).filter(Boolean)
);
const allFilteredSelected = computed(
  () => filtered.value.length > 0 && filtered.value.every((it) => selected.value.includes(it.id))
);

async function load() {
  loading.value = true;
  error.value = '';
  pickNotice.value = '';
  try {
    const data = await fetchLibrary({ kind: props.kind });
    items.value = Array.isArray(data.items) ? data.items : [];
    const valid = new Set(items.value.map((it) => it.id));
    const preset = Array.isArray(props.initial) ? props.initial : [];
    const merged = [...new Set([...preset, ...selected.value])].filter((id) => valid.has(id));
    selected.value = props.max > 0 ? merged.slice(0, props.max) : merged;
  } catch (err) {
    error.value = err?.message || '读取素材库失败';
  } finally {
    loading.value = false;
  }
}

function toggle(item) {
  pickNotice.value = '';
  if (!props.multiple) {
    selected.value = [item.id];
    return;
  }
  const idx = selected.value.indexOf(item.id);
  if (idx >= 0) {
    selected.value.splice(idx, 1);
    return;
  }
  if (selected.value.length >= limit.value) return;
  selected.value.push(item.id);
}

/** 全选 / 取消全选当前筛选结果（搜索后只作用于匹配项；多选上限内按顺序补选） */
function toggleSelectFiltered() {
  if (!props.multiple) return;
  pickNotice.value = '';
  const ids = filtered.value.map((it) => it.id);
  if (!ids.length) return;
  if (allFilteredSelected.value) {
    const drop = new Set(ids);
    selected.value = selected.value.filter((id) => !drop.has(id));
    return;
  }
  const have = new Set(selected.value);
  let skipped = 0;
  for (const id of ids) {
    if (have.has(id)) continue;
    if (selected.value.length >= limit.value) {
      skipped += 1;
      continue;
    }
    selected.value.push(id);
    have.add(id);
  }
  if (skipped) pickNotice.value = `最多只能选择 ${limit.value} 个，已选满上限，还有 ${skipped} 个未选中`;
}

function isSelected(id) {
  return selected.value.includes(id);
}

function clearSelected() {
  selected.value = [];
  pickNotice.value = '';
}

function confirmPick() {
  if (!selectedItems.value.length) return;
  emit('confirm', selectedItems.value.slice());
}

function onKeydown(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
  document.body.style.overflow = 'hidden';
  load();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  document.body.style.overflow = '';
});
</script>

<template>
  <Teleport to="body">
    <div class="lp-mask" role="dialog" aria-modal="true" :aria-label="heading" @click.self="emit('close')">
      <div class="lp-panel">
        <header class="lp-head">
          <div>
            <h3>{{ heading }}</h3>
            <p>
              <template v-if="kind === 'image'">选择已入库的图片，无需重新上传</template>
              <template v-else>选择已入库的视频，无需重新上传</template>
            </p>
          </div>
          <div class="lp-head-actions">
            <!-- Phosphor Icons v2.1.1 Light, MIT: arrow-up-right, x, play, check -->
            <a class="lp-link" href="/library" target="_blank" rel="noopener">管理素材库<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M198,64V168a6,6,0,0,1-12,0V78.48L68.24,196.24a6,6,0,0,1-8.48-8.48L177.52,70H88a6,6,0,0,1,0-12H192A6,6,0,0,1,198,64Z" /></svg></a>
            <button type="button" class="lp-icon" aria-label="关闭" @click="emit('close')"><svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z" /></svg></button>
          </div>
        </header>

        <div class="lp-toolbar">
          <div class="lp-search">
            <input
              v-model="keyword"
              type="search"
              :placeholder="`搜索${kindLabel}名称、标签或提示词…`"
              title="空格分隔多个词需全部命中；匹配名称、标签和生成参数（提示词/负向词/模板与字段值）；以 # 开头只搜索标签"
              aria-label="搜索素材"
            />
          </div>
          <select v-if="tagList.length" v-model="activeTag" class="lp-tag-select" aria-label="按标签筛选">
            <option value="">全部标签</option>
            <option v-for="t in tagList" :key="t.key" :value="t.name">#{{ t.name }}（{{ t.count }}）</option>
          </select>
          <button
            v-if="multiple"
            type="button"
            class="lp-ghost lp-select-all"
            :disabled="loading || !filtered.length"
            :title="`${allFilteredSelected ? '取消选择' : '选择'}当前列表中的 ${filtered.length} 个${kindLabel}`"
            @click="toggleSelectFiltered"
          >
            {{ allFilteredSelected ? '取消全选' : '全选当前' }}
          </button>
          <span class="lp-count">共 {{ items.length }} 个{{ kindLabel }}</span>
          <button type="button" class="lp-ghost" :disabled="loading" @click="load">刷新</button>
        </div>

        <div class="lp-body">
          <p v-if="error" class="lp-alert" role="alert">{{ error }}</p>
          <div v-if="loading" class="lp-empty">正在读取素材库…</div>
          <div v-else-if="!items.length" class="lp-empty">
            <b>素材库里还没有{{ kindLabel }}</b>
            <span>到素材库页面上传后，这里就能直接选用。</span>
            <a class="lp-primary-link" href="/library" target="_blank" rel="noopener">去素材库上传<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M198,64V168a6,6,0,0,1-12,0V78.48L68.24,196.24a6,6,0,0,1-8.48-8.48L177.52,70H88a6,6,0,0,1,0-12H192A6,6,0,0,1,198,64Z" /></svg></a>
          </div>
          <div v-else-if="!filtered.length" class="lp-empty">没有找到匹配{{ filterHint }}的{{ kindLabel }}</div>
          <div v-else class="lp-grid">
            <button
              v-for="item in filtered"
              :key="item.id"
              type="button"
              class="lp-card"
              :class="{ 'is-selected': isSelected(item.id) }"
              :aria-pressed="isSelected(item.id)"
              @click="toggle(item)"
            >
              <span class="lp-thumb">
                <img
                  v-if="item.thumb && !thumbFailed[item.id]"
                  :src="libraryThumbUrl(item.id, item.updatedAt)"
                  :alt="item.name"
                  loading="lazy"
                  @error="thumbFailed[item.id] = true"
                />
                <video
                  v-else-if="item.kind === 'video'"
                  :src="`${libraryMediaUrl(item.id)}#t=0.1`"
                  muted
                  preload="metadata"
                  playsinline
                ></video>
                <img v-else :src="libraryMediaUrl(item.id)" :alt="item.name" loading="lazy" />
                <span v-if="item.kind === 'video'" class="lp-play"><svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M231.36,116.19,87.28,28.06a14,14,0,0,0-14.18-.27A13.69,13.69,0,0,0,66,39.87V216.13a13.69,13.69,0,0,0,7.1,12.08,14,14,0,0,0,14.18-.27l144.08-88.13a13.82,13.82,0,0,0,0-23.62Zm-6.26,13.38L81,217.7a2,2,0,0,1-2.06,0,1.78,1.78,0,0,1-1-1.61V39.87a1.78,1.78,0,0,1,1-1.61A2.06,2.06,0,0,1,80,38a2,2,0,0,1,1,.31L225.1,126.43a1.82,1.82,0,0,1,0,3.14Z" /></svg></span>
                <span v-if="item.kind === 'video' && item.duration" class="lp-duration">
                  {{ formatDuration(item.duration) }}
                </span>
                <span class="lp-check" :class="{ on: isSelected(item.id) }">
                  <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M228.24,76.24l-128,128a6,6,0,0,1-8.48,0l-56-56a6,6,0,0,1,8.48-8.48L96,191.51,219.76,67.76a6,6,0,0,1,8.48,8.48Z" /></svg>
                </span>
              </span>
              <span class="lp-info">
                <b :title="item.name">{{ item.name }}</b>
                <small>
                  <template v-if="item.width && item.height">{{ item.width }}×{{ item.height }} · </template>
                  {{ formatBytes(item.size) }}
                </small>
                <small v-if="item.tags && item.tags.length" class="lp-tags" :title="item.tags.map((t) => `#${t}`).join(' ')">
                  {{ item.tags.slice(0, 2).map((t) => `#${t}`).join(' ') }}<template v-if="item.tags.length > 2"> +{{ item.tags.length - 2 }}</template>
                </small>
                <small
                  v-if="item.params"
                  class="lp-params"
                  :title="libraryParamsPrompt(item.params) || libraryParamsBadge(item.params)"
                >
                  <span class="lp-param-badge">{{ libraryParamsBadge(item.params) || '可复用参数' }}</span>
                  <span class="lp-param-prompt">{{ libraryParamsPrompt(item.params) }}</span>
                </small>
              </span>
            </button>
          </div>
        </div>

        <footer class="lp-foot">
          <div class="lp-foot-info">
            <template v-if="multiple">
              已选 <b>{{ selected.length }}</b>
              <template v-if="Number.isFinite(limit)"> / 最多 {{ limit }} 个</template>
              <button v-if="selected.length" type="button" class="lp-clear" @click="clearSelected">清空已选</button>
            </template>
            <template v-else>
              {{ selected.length ? '已选 1 个' : '请选择 1 个素材' }}
            </template>
            <span v-if="pickNotice" class="lp-pick-notice">{{ pickNotice }}</span>
          </div>
          <div class="lp-foot-actions">
            <button type="button" class="lp-ghost" @click="emit('close')">取消</button>
            <button type="button" class="lp-confirm" :disabled="!selected.length" @click="confirmPick">
              确定使用{{ selected.length ? `（${selected.length}）` : '' }}
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.lp-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(18, 22, 34, 0.46);
  backdrop-filter: blur(2px);
}
.lp-panel {
  width: min(960px, 100%);
  max-height: min(82vh, 760px);
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 16px;
  border: 1px solid rgba(20, 26, 45, 0.1);
  box-shadow: 0 24px 60px rgba(15, 19, 30, 0.22);
  overflow: hidden;
  color: #1f2430;
  font-family: inherit;
}
.lp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 22px 12px;
}
.lp-head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: 0.2px;
}
.lp-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: #7b8194;
}
.lp-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}
.lp-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #4f8f21;
  text-decoration: none;
  white-space: nowrap;
}
.lp-link svg {
  width: 13px;
  height: 13px;
}
.lp-link:hover {
  text-decoration: underline;
}
.lp-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  background: #f2f3f7;
  color: #5a6073;
  cursor: pointer;
}
.lp-icon svg {
  width: 15px;
  height: 15px;
}
.lp-icon:hover {
  background: #e8eaf1;
  color: #232733;
}
.lp-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 0 22px 12px;
}
.lp-search {
  flex: 1 1 auto;
  min-width: 0;
}
.lp-search input {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  background: #fafbfe;
  font-size: 13px;
  color: #1f2430;
  outline: none;
  box-sizing: border-box;
}
.lp-search input:focus {
  border-color: rgba(79, 143, 33, 0.55);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.lp-tag-select {
  flex: 0 1 170px;
  min-width: 110px;
  height: 36px;
  padding: 0 8px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  background: #fafbfe;
  font-size: 12.5px;
  color: #3c4254;
  font-family: inherit;
  outline: none;
  box-sizing: border-box;
  cursor: pointer;
}
.lp-tag-select:focus {
  border-color: rgba(79, 143, 33, 0.55);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.lp-count {
  flex: 0 0 auto;
  font-size: 12px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
}
.lp-ghost {
  height: 34px;
  padding: 0 12px;
  border: 1px solid #dde0ea;
  border-radius: 8px;
  background: #fff;
  color: #5a6073;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.lp-ghost:hover:not(:disabled) {
  border-color: #c5cad8;
  color: #232733;
}
.lp-ghost:disabled {
  opacity: 0.55;
  cursor: default;
}
.lp-body {
  flex: 1 1 auto;
  min-height: 180px;
  overflow-y: auto;
  padding: 4px 22px 18px;
  background: #f7f8fb;
  border-top: 1px solid #eef0f5;
  border-bottom: 1px solid #eef0f5;
}
.lp-alert {
  margin: 12px 0 0;
  padding: 9px 12px;
  border-radius: 9px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37;
  font-size: 12.5px;
}
.lp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 52px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #8a90a2;
}
.lp-empty b {
  font-size: 13.5px;
  color: #3c4254;
  font-weight: 600;
}
.lp-primary-link {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 34px;
  padding: 0 14px;
  border-radius: 9px;
  background: #4f8f21;
  color: #fff !important;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
}
.lp-primary-link svg {
  width: 13px;
  height: 13px;
}
.lp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: 12px;
  padding-top: 14px;
}
.lp-card {
  display: flex;
  flex-direction: column;
  padding: 0;
  border: 1.5px solid #e3e6ef;
  border-radius: 11px;
  background: #fff;
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.14s ease, box-shadow 0.14s ease, transform 0.14s ease;
}
.lp-card:hover {
  border-color: rgba(79, 143, 33, 0.5);
  box-shadow: 0 6px 16px rgba(20, 26, 45, 0.08);
  transform: translateY(-1px);
}
.lp-card.is-selected {
  border-color: #4f8f21;
  box-shadow: 0 0 0 2px rgba(79, 143, 33, 0.16);
}
.lp-thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 4 / 3;
  background: repeating-conic-gradient(#f0f1f5 0% 25%, #fafbfd 0% 50%) 50% / 16px 16px;
  overflow: hidden;
}
.lp-thumb img,
.lp-thumb video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.lp-play {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(15, 19, 30, 0.58);
  color: #fff;
  pointer-events: none;
}
.lp-play svg {
  width: 14px;
  height: 14px;
}
.lp-duration {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(15, 19, 30, 0.66);
  color: #fff;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.lp-check {
  position: absolute;
  left: 6px;
  top: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.9);
  border: 1.5px solid #c8cddb;
  color: transparent;
  transition: 0.14s ease;
}
.lp-check svg {
  width: 13px;
  height: 13px;
}
.lp-check.on {
  background: #4f8f21;
  border-color: #4f8f21;
  color: #fff;
}
.lp-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 9px;
  min-width: 0;
}
.lp-info b {
  font-size: 12px;
  font-weight: 600;
  color: #232733;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lp-info small {
  font-size: 11px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lp-info small.lp-tags {
  color: #4f7a2a;
  font-size: 10.5px;
  font-variant-numeric: normal;
}
.lp-info small.lp-params {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 10.5px;
  font-variant-numeric: normal;
}
.lp-param-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: #eef5e6;
  color: #3c6f15;
  font-size: 10px;
  font-weight: 550;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lp-param-prompt {
  flex: 1 1 auto;
  min-width: 0;
  color: #7b8194;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 22px;
  background: #fff;
}
.lp-foot-info {
  font-size: 12.5px;
  color: #6b7186;
  font-variant-numeric: tabular-nums;
}
.lp-foot-info b {
  color: #3c6f15;
  font-weight: 650;
}
.lp-pick-notice {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: #b02a37;
}
.lp-clear {
  margin-left: 8px;
  padding: 0;
  border: none;
  background: none;
  color: #4f8f21;
  font-size: 12px;
  cursor: pointer;
}
.lp-clear:hover {
  text-decoration: underline;
}
.lp-select-all {
  height: 36px;
}
.lp-foot-actions {
  display: flex;
  gap: 9px;
}
.lp-confirm {
  height: 36px;
  padding: 0 18px;
  border: none;
  border-radius: 9px;
  background: #4f8f21;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.lp-confirm:hover:not(:disabled) {
  background: #447d1c;
}
.lp-confirm:disabled {
  background: #c9d8bb;
  cursor: default;
}
@media (max-width: 640px) {
  .lp-mask {
    padding: 12px;
  }
  .lp-grid {
    grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
  }
  .lp-link {
    display: none;
  }
}
</style>
