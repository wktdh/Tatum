<!-- 素材库管理页：集中管理本机图片与视频素材，供创作与编辑页面直接选用 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import logoUrl from '../../tatum-logo.png';
import {
  deleteLibraryItem,
  fetchLibrary,
  formatBytes,
  formatDuration,
  formatWhen,
  libraryArchiveUrl,
  libraryDownloadUrl,
  libraryMediaUrl,
  libraryThumbUrl,
  renameLibraryItem,
  updateLibraryItem,
  uploadLibraryFile,
} from '../library-api.js';
import { LIBRARY_MAX_TAGS, libraryItemMatches, mergeTags } from '../library-tags.js';
import AuthUserButton from '../auth/AuthUserButton.vue';
import TagEditor from './TagEditor.vue';
import { copyText } from '../ui.js';
import { fetchConfig } from '../api.js';
import {
  collectParamFacets,
  libraryModeLabel,
  libraryParamsBadge,
  libraryParamsPrompt,
  librarySourceLabel,
} from '../library-params.js';

const items = ref([]);
const loading = ref(false);
const error = ref('');
const activeKind = ref('all');
const keyword = ref('');
// 当前选中的标签筛选（空 = 不按标签筛选）
const activeTag = ref('');
// 生成参数筛选（空 = 不限）与仅看带参数的素材
const activeMode = ref('');
const activeStyle = ref('');
const activeTemplate = ref('');
const onlyWithParams = ref(false);
const styleLabels = reactive({});
const templateDefs = reactive({}); // 模板 id → { name, fields: [{ key, label }] }
const dragOver = ref(false);
const fileInput = ref(null);
const uploading = ref(false);
const uploadTotal = ref(0);
const uploadDone = ref(0);
// 上传中的占位卡：与素材网格同款骨架屏，每传完一张由真实卡片替换，不再单列文件名清单
const pending = ref([]); // { key, kind }
let uploadSeq = 0;
const skeletonSlots = Array.from({ length: 8 }, (_, i) => i);
const uploadLabel = computed(() => {
  if (!uploading.value) return '选择图片或视频';
  if (uploadTotal.value > 1) return `正在上传 ${Math.min(uploadDone.value + 1, uploadTotal.value)}/${uploadTotal.value}…`;
  return '正在上传…';
});
const thumbFailed = reactive({});
const failedMedia = reactive({});

const preview = ref(null);
// 编辑弹窗：名称 + 标签
const editTarget = ref(null);
const editName = ref('');
const editTags = ref([]);
const editError = ref('');
const editing = ref(false);
const editTagEditor = ref(null);
const deleteTarget = ref(null);
const deleteError = ref('');
const deleting = ref(false);
const clearParamsBusy = ref(false);

// 多选与批量操作
const selectMode = ref(false);
const selectedIds = ref([]);
const bulkBusy = ref(false);
const bulkStatus = ref('');
const bulkDeleteOpen = ref(false);
const bulkError = ref('');
const prefixOpen = ref(false);
const prefixValue = ref('');
const prefixError = ref('');
// 批量追加标签弹窗
const bulkTagOpen = ref(false);
const bulkTagValues = ref([]);
const bulkTagError = ref('');
const bulkTagEditor = ref(null);
const notice = ref('');
let noticeTimer = 0;

const counts = computed(() => {
  const image = { count: 0, bytes: 0 };
  const video = { count: 0, bytes: 0 };
  for (const it of items.value) {
    const bucket = it.kind === 'video' ? video : image;
    bucket.count += 1;
    bucket.bytes += Number(it.size) || 0;
  }
  return { image, video, total: { count: image.count + video.count, bytes: image.bytes + video.bytes } };
});

// 当前分类下的素材（标签分面与列表共用，不受关键词与已选标签影响）
const kindItems = computed(() =>
  items.value.filter((it) => activeKind.value === 'all' || it.kind === activeKind.value)
);

// 标签分面：按当前分类汇总标签出现次数，次数多的在前
const tagList = computed(() => {
  const map = new Map();
  for (const it of kindItems.value) {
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

// 全库去重后的标签名（供编辑/批量加标签时的候选提示）
const allTagNames = computed(() => {
  const map = new Map();
  for (const it of items.value) {
    for (const raw of it.tags || []) {
      const name = String(raw);
      const key = name.toLowerCase();
      if (!map.has(key)) map.set(key, name);
    }
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
});

// 切换分类、重新加载或删除最后一个带某标签的素材后，自动清除已失效的标签筛选
watch(tagList, (list) => {
  if (!activeTag.value) return;
  const key = activeTag.value.toLowerCase();
  if (!list.some((t) => t.key === key)) activeTag.value = '';
});

// 生成参数分面（按当前分类汇总，供参数筛选与计数）
const paramFacets = computed(() => collectParamFacets(kindItems.value));
const modeOptions = computed(() =>
  paramFacets.value.modes.map((m) => ({ value: m.value, label: libraryModeLabel(m.value) || m.value, count: m.count }))
);
const styleOptions = computed(() =>
  paramFacets.value.styles.map((s) => ({ value: s.value, label: styleLabels[s.value] || s.value, count: s.count }))
);
const templateOptions = computed(() =>
  paramFacets.value.templates.map((t) => ({ value: t.id, label: t.name || t.id, count: t.count }))
);
// 切换分类或素材参数变化后，清除已不存在的参数筛选项
watch(paramFacets, (f) => {
  if (activeMode.value && !f.modes.some((m) => m.value === activeMode.value)) activeMode.value = '';
  if (activeStyle.value && !f.styles.some((s) => s.value === activeStyle.value)) activeStyle.value = '';
  if (activeTemplate.value && !f.templates.some((t) => t.id === activeTemplate.value)) activeTemplate.value = '';
  if (onlyWithParams.value && !f.withParams) onlyWithParams.value = false;
});

const hasParamFilter = computed(
  () => Boolean(activeMode.value || activeStyle.value || activeTemplate.value || onlyWithParams.value)
);
const hasFilter = computed(() => Boolean(keyword.value.trim() || activeTag.value || hasParamFilter.value));

const filtered = computed(() =>
  kindItems.value.filter((it) =>
    libraryItemMatches(it, {
      keyword: keyword.value,
      tag: activeTag.value,
      mode: activeMode.value,
      style: activeStyle.value,
      template: activeTemplate.value,
      hasParams: onlyWithParams.value,
    })
  )
);

function clearAllFilters() {
  keyword.value = '';
  activeTag.value = '';
  activeMode.value = '';
  activeStyle.value = '';
  activeTemplate.value = '';
  onlyWithParams.value = false;
}

const selectedSet = computed(() => new Set(selectedIds.value));
const selectedItems = computed(() => items.value.filter((it) => selectedSet.value.has(it.id)));
const allFilteredSelected = computed(
  () => filtered.value.length > 0 && filtered.value.every((it) => selectedSet.value.has(it.id))
);
const archiveUrl = computed(() => libraryArchiveUrl(selectedIds.value));

const tabs = computed(() => [
  { id: 'all', label: '全部', count: counts.value.total.count },
  { id: 'image', label: '图片', count: counts.value.image.count },
  { id: 'video', label: '视频', count: counts.value.video.count },
]);

const emptyText = computed(() => {
  const parts = [];
  const kw = keyword.value.trim();
  if (kw) parts.push(`关键词「${kw}」`);
  if (activeTag.value) parts.push(`标签「#${activeTag.value}」`);
  if (activeMode.value) parts.push(`模式「${libraryModeLabel(activeMode.value) || activeMode.value}」`);
  if (activeStyle.value) parts.push(`风格「${styleLabels[activeStyle.value] || activeStyle.value}」`);
  if (activeTemplate.value) parts.push(`模板「${templateLabels[activeTemplate.value] || activeTemplate.value}」`);
  if (onlyWithParams.value) parts.push('仅带生成参数');
  if (parts.length) return `没有找到同时匹配 ${parts.join('、')} 的素材`;
  if (activeKind.value === 'image') return '还没有图片素材，上传后创作页可直接选用';
  if (activeKind.value === 'video') return '还没有视频素材，上传后视频编辑器可直接添加';
  return '素材库还是空的，上传图片或视频开始积累可复用素材';
});

// 生成参数展示辅助（预览弹窗）
const QUALITY_LABELS = { auto: '自动', low: '低', medium: '中', high: '高' };
const templateLabels = computed(() =>
  Object.fromEntries(templateOptions.value.map((t) => [t.value, t.label]))
);
const previewInfo = computed(() => {
  const item = preview.value;
  const p = item?.params;
  if (!p || typeof p !== 'object') return null;
  const rows = [];
  const modeLabel = libraryModeLabel(p.mode) || (item.kind === 'video' ? '视频' : '图片');
  const modeSource =
    p.source === 'batch' || p.source === 'refine' || (p.source === 'inpaint' && p.mode !== 'inpaint')
      ? `${modeLabel} · ${librarySourceLabel(p.source)}`
      : modeLabel;
  rows.push(['模式', modeSource]);
  if (p.template) rows.push(['模板', `${p.template.name || p.template.id}（v${p.template.version || 1}）`]);
  if (p.style && p.style !== 'none') rows.push(['风格', styleLabels[p.style] || p.style]);
  if (p.ratio) {
    const ratioText =
      p.ratio === 'source'
        ? '原图尺寸'
        : p.ratio === 'custom'
          ? p.size
            ? `${p.size.width} × ${p.size.height}`
            : '自定义尺寸'
          : p.ratio;
    rows.push(['画幅', ratioText]);
  }
  if (p.count) rows.push(['数量', `${p.count} 张`]);
  if (p.strength !== undefined) rows.push(['改写幅度', Number(p.strength).toFixed(2)]);
  if (p.seed) rows.push(['种子', String(p.seed)]);
  if (p.quality) rows.push(['清晰度', QUALITY_LABELS[p.quality] || p.quality]);
  if (p.resolution || p.duration) {
    rows.push(['规格', [p.resolution, p.duration ? `${p.duration}s` : ''].filter(Boolean).join(' · ')]);
  }
  if (p.refCount) rows.push(['参考图', `${p.refCount} 张（仅记录数量，不保存图片）`]);
  if (p.inpaint) {
    rows.push([
      '局部重绘',
      `羽化 ${p.inpaint.feather ?? 0} · ${p.inpaint.preserveOutside === false ? '不保留选区外' : '保留选区外'}`,
    ]);
  }
  if (p.provider) rows.push(['模型', String(p.provider).replace(/^[^·]+·\s*/, '') || p.provider]);
  let template = null;
  if (p.template && p.templateValues && typeof p.templateValues === 'object') {
    const defs = templateDefs[p.template.id]?.fields || [];
    const entries = Object.entries(p.templateValues).map(([key, value]) => {
      const field = defs.find((f) => f.key === key);
      let display;
      if (typeof value === 'boolean') display = value ? '是' : '否';
      else display = String(value ?? '');
      return [field?.label || key, display || '（空）'];
    });
    if (entries.length) template = { name: p.template.name || p.template.id, version: p.template.version || 1, entries };
  }
  const prompt = typeof p.prompt === 'string' ? p.prompt : '';
  const promptFinal = typeof p.promptFinal === 'string' && p.promptFinal !== prompt ? p.promptFinal : '';
  const negative = typeof p.negativePrompt === 'string' && p.negativePrompt ? p.negativePrompt : typeof p.negativeFinal === 'string' ? p.negativeFinal : '';
  return { rows, template, prompt: prompt || promptFinal, promptFinal: prompt ? promptFinal : '', negative };
});

function reuseHref(item) {
  return `/?reuse=${encodeURIComponent(item.id)}`;
}

function paramBadge(item) {
  return libraryParamsBadge(item?.params);
}

function paramPrompt(item) {
  return libraryParamsPrompt(item?.params);
}

async function copyPreviewText(text, label) {
  if (!text) return;
  const ok = await copyText(text);
  showNotice(ok ? `${label}已复制` : '复制失败');
}

// 上传占位卡跟随当前分类筛选；搜索或按标签筛选时隐藏，避免与「没有找到」提示冲突
const visiblePending = computed(() => {
  if (hasFilter.value) return [];
  if (activeKind.value === 'all') return pending.value;
  return pending.value.filter((p) => p.kind === activeKind.value);
});

function toggleTagFilter(tag) {
  const key = String(tag || '').toLowerCase();
  if (!key) return;
  activeTag.value = activeTag.value && activeTag.value.toLowerCase() === key ? '' : String(tag);
}

function isTagActive(tag) {
  return Boolean(activeTag.value) && String(tag).toLowerCase() === activeTag.value.toLowerCase();
}

function guessKind(file) {
  const type = String(file?.type || '');
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/')) return 'image';
  return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file?.name || '') ? 'video' : 'image';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const data = await fetchLibrary({});
    items.value = Array.isArray(data.items) ? data.items : [];
    const valid = new Set(items.value.map((it) => it.id));
    if (selectedIds.value.length) selectedIds.value = selectedIds.value.filter((id) => valid.has(id));
  } catch (err) {
    error.value = err?.message || '读取素材库失败';
  } finally {
    loading.value = false;
  }
}

async function loadConfigMeta() {
  try {
    const cfg = await fetchConfig();
    for (const s of cfg?.styles || []) {
      if (s?.id) styleLabels[s.id] = s.label || s.id;
    }
    for (const t of cfg?.templates || []) {
      if (!t?.id) continue;
      templateDefs[t.id] = {
        name: t.name || t.id,
        fields: Array.isArray(t.fields)
          ? t.fields.map((f) => ({ key: f.key, label: f.label || f.key }))
          : [],
      };
    }
  } catch {
    // 配置读取失败只影响风格/模板字段名的友好展示，不影响筛选与复用
  }
}

function openFilePicker() {
  if (uploading.value) return;
  fileInput.value?.click();
}

function onFilePick(e) {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (files.length) startUpload(files);
}

function onDrop(e) {
  dragOver.value = false;
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length && !uploading.value) startUpload(files);
}

async function startUpload(files) {
  if (uploading.value) return;
  uploading.value = true;
  error.value = '';
  uploadTotal.value = files.length;
  uploadDone.value = 0;
  pending.value = files.map((file, i) => ({ key: `slot-${Date.now()}-${uploadSeq++}-${i}`, kind: guessKind(file) }));
  let succeeded = 0;
  const failures = [];
  try {
    for (const file of files) {
      try {
        const item = await uploadLibraryFile(file);
        if (item && item.id) {
          // 传完一张就替换掉一张占位卡，列表顶部立即出现真实卡片
          if (!items.value.some((it) => it.id === item.id)) items.value.unshift(item);
        }
        succeeded += 1;
      } catch (err) {
        failures.push(`「${file?.name || '未命名素材'}」${err?.message || '上传失败'}`);
      } finally {
        uploadDone.value += 1;
        pending.value = pending.value.slice(1);
      }
    }
  } finally {
    uploading.value = false;
    uploadTotal.value = 0;
    uploadDone.value = 0;
    pending.value = [];
    if (succeeded) await load();
    if (failures.length) {
      error.value = failures.length === 1 ? `上传失败：${failures[0]}` : `有 ${failures.length} 个文件上传失败：${failures.join('；')}`;
    }
  }
}

function openPreview(item) {
  preview.value = item;
}

function closePreview() {
  preview.value = null;
}

function openEdit(item) {
  editTarget.value = item;
  editName.value = item.name || '';
  editTags.value = Array.isArray(item.tags) ? item.tags.slice() : [];
  editError.value = '';
}

function closeEdit() {
  if (editing.value) return;
  editTarget.value = null;
  editError.value = '';
}

/** 用接口返回的最新条目替换列表与预览中的旧数据 */
function applyUpdatedItem(updated) {
  if (!updated?.id) return;
  const idx = items.value.findIndex((it) => it.id === updated.id);
  if (idx >= 0) items.value[idx] = updated;
  if (preview.value?.id === updated.id) preview.value = updated;
}

async function submitEdit() {
  const target = editTarget.value;
  if (!target || editing.value) return;
  // 先把标签输入框里还没回车的文字提交为标签；校验失败时中止保存
  if (editTagEditor.value && !editTagEditor.value.commit()) return;
  const name = editName.value.trim();
  if (!name) {
    editError.value = '请输入素材名称';
    return;
  }
  const tags = mergeTags([], editTags.value);
  const oldTags = Array.isArray(target.tags) ? target.tags : [];
  const payload = {};
  if (name !== target.name) payload.name = name;
  if (tags.length !== oldTags.length || tags.some((t, i) => t !== oldTags[i])) payload.tags = tags;
  if (!Object.keys(payload).length) {
    editTarget.value = null;
    return;
  }
  editing.value = true;
  editError.value = '';
  try {
    const res = await updateLibraryItem(target.id, payload);
    if (res?.item) applyUpdatedItem(res.item);
    editTarget.value = null;
  } catch (err) {
    editError.value = err?.message || '保存失败';
  } finally {
    editing.value = false;
  }
}

/** 清除该素材保存的生成参数（不影响素材文件、名称与标签） */
async function clearItemParams() {
  const target = editTarget.value;
  if (!target || clearParamsBusy.value) return;
  clearParamsBusy.value = true;
  editError.value = '';
  try {
    const res = await updateLibraryItem(target.id, { params: null });
    if (res?.item) {
      applyUpdatedItem(res.item);
      editTarget.value = res.item;
    }
    showNotice('已清除该素材的生成参数');
  } catch (err) {
    editError.value = err?.message || '清除生成参数失败';
  } finally {
    clearParamsBusy.value = false;
  }
}

function askDelete(item) {
  deleteTarget.value = item;
  deleteError.value = '';
}

function closeDelete() {
  if (deleting.value) return;
  deleteTarget.value = null;
  deleteError.value = '';
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await deleteLibraryItem(target.id);
    items.value = items.value.filter((it) => it.id !== target.id);
    selectedIds.value = selectedIds.value.filter((id) => id !== target.id);
    if (preview.value?.id === target.id) preview.value = null;
    deleteTarget.value = null;
  } catch (err) {
    deleteError.value = err?.message || '删除失败';
  } finally {
    deleting.value = false;
  }
}

function showNotice(message) {
  notice.value = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = '';
  }, 4500);
}

function toggleSelectMode() {
  if (selectMode.value) {
    exitSelectMode();
    return;
  }
  selectMode.value = true;
}

function exitSelectMode() {
  if (bulkBusy.value) return;
  selectMode.value = false;
  selectedIds.value = [];
  bulkDeleteOpen.value = false;
  prefixOpen.value = false;
  bulkTagOpen.value = false;
  bulkError.value = '';
  prefixError.value = '';
  bulkTagError.value = '';
}

function toggleSelect(id) {
  if (bulkBusy.value) return;
  const idx = selectedIds.value.indexOf(id);
  if (idx >= 0) selectedIds.value.splice(idx, 1);
  else selectedIds.value.push(id);
}

function toggleSelectFiltered() {
  if (bulkBusy.value) return;
  const ids = filtered.value.map((it) => it.id);
  if (!ids.length) return;
  if (allFilteredSelected.value) {
    const drop = new Set(ids);
    selectedIds.value = selectedIds.value.filter((id) => !drop.has(id));
  } else {
    const have = new Set(selectedIds.value);
    for (const id of ids) {
      if (!have.has(id)) {
        selectedIds.value.push(id);
        have.add(id);
      }
    }
  }
}

async function mapLimit(list, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const idx = next++;
      await fn(list[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function confirmBulkDelete() {
  const targets = selectedItems.value.slice();
  if (!targets.length || bulkBusy.value) return;
  bulkBusy.value = true;
  bulkError.value = '';
  error.value = '';
  const failedIds = new Set();
  const failures = [];
  let done = 0;
  bulkStatus.value = `正在删除 0/${targets.length}…`;
  try {
    await mapLimit(targets, 3, async (it) => {
      try {
        await deleteLibraryItem(it.id);
      } catch (err) {
        failedIds.add(it.id);
        failures.push(`「${it.name}」${err?.message || '删除失败'}`);
      } finally {
        done += 1;
        bulkStatus.value = `正在删除 ${done}/${targets.length}…`;
      }
    });
    bulkDeleteOpen.value = false;
    selectedIds.value = selectedIds.value.filter((id) => failedIds.has(id));
    await load();
    const okCount = targets.length - failures.length;
    if (okCount) showNotice(`已从素材库删除 ${okCount} 个素材（不影响已生成作品和其他文件夹里的原文件）`);
    if (failures.length) {
      error.value =
        failures.length === 1 ? `删除失败：${failures[0]}` : `有 ${failures.length} 个素材删除失败：${failures.join('；')}`;
    }
  } finally {
    bulkBusy.value = false;
    bulkStatus.value = '';
  }
}

function askBulkDeleteOpen() {
  if (!selectedIds.value.length || bulkBusy.value) return;
  bulkError.value = '';
  bulkDeleteOpen.value = true;
}

function closeBulkDelete() {
  if (bulkBusy.value) return;
  bulkDeleteOpen.value = false;
  bulkError.value = '';
}

function openPrefix() {
  if (!selectedIds.value.length || bulkBusy.value) return;
  prefixValue.value = '';
  prefixError.value = '';
  prefixOpen.value = true;
}

function closePrefix() {
  if (bulkBusy.value) return;
  prefixOpen.value = false;
  prefixError.value = '';
}

async function confirmPrefix() {
  const prefix = prefixValue.value.trim();
  if (!prefix) {
    prefixError.value = '请输入要添加的前缀';
    return;
  }
  if (prefix.length > 40) {
    prefixError.value = '前缀最多 40 个字符';
    return;
  }
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(prefix)) {
    prefixError.value = '前缀不能包含 \\ / : * ? " < > | 等字符';
    return;
  }
  const targets = selectedItems.value.slice();
  if (!targets.length || bulkBusy.value) return;
  bulkBusy.value = true;
  prefixError.value = '';
  error.value = '';
  const failures = [];
  let done = 0;
  bulkStatus.value = `正在重命名 0/${targets.length}…`;
  try {
    await mapLimit(targets, 3, async (it) => {
      try {
        await renameLibraryItem(it.id, `${prefix}${it.name}`);
      } catch (err) {
        failures.push(`「${it.name}」${err?.message || '重命名失败'}`);
      } finally {
        done += 1;
        bulkStatus.value = `正在重命名 ${done}/${targets.length}…`;
      }
    });
    prefixOpen.value = false;
    await load();
    const okCount = targets.length - failures.length;
    if (okCount) showNotice(`已为 ${okCount} 个素材名称加上前缀「${prefix}」`);
    if (failures.length) {
      error.value =
        failures.length === 1 ? `重命名失败：${failures[0]}` : `有 ${failures.length} 个素材重命名失败：${failures.join('；')}`;
    }
  } finally {
    bulkBusy.value = false;
    bulkStatus.value = '';
  }
}

function openBulkTag() {
  if (!selectedIds.value.length || bulkBusy.value) return;
  bulkTagValues.value = [];
  bulkTagError.value = '';
  bulkTagOpen.value = true;
}

function closeBulkTag() {
  if (bulkBusy.value) return;
  bulkTagOpen.value = false;
  bulkTagError.value = '';
}

async function confirmBulkTag() {
  if (bulkBusy.value) return;
  if (bulkTagEditor.value && !bulkTagEditor.value.commit()) return;
  const add = mergeTags([], bulkTagValues.value);
  if (!add.length) {
    bulkTagError.value = '请先输入要添加的标签';
    return;
  }
  const targets = selectedItems.value.slice();
  if (!targets.length) {
    bulkTagError.value = '所选素材已不存在，请刷新后重试';
    return;
  }
  bulkBusy.value = true;
  bulkTagError.value = '';
  error.value = '';
  const failures = [];
  let updatedCount = 0;
  let unchanged = 0;
  let done = 0;
  bulkStatus.value = `正在添加标签 0/${targets.length}…`;
  try {
    await mapLimit(targets, 3, async (it) => {
      try {
        const oldTags = Array.isArray(it.tags) ? it.tags : [];
        const merged = mergeTags(oldTags, add);
        if (merged.length === oldTags.length) {
          unchanged += 1;
        } else if (merged.length > LIBRARY_MAX_TAGS) {
          failures.push(`「${it.name}」已有 ${oldTags.length} 个标签，最多 ${LIBRARY_MAX_TAGS} 个`);
        } else {
          await updateLibraryItem(it.id, { tags: merged });
          updatedCount += 1;
        }
      } catch (err) {
        failures.push(`「${it.name}」${err?.message || '添加标签失败'}`);
      } finally {
        done += 1;
        bulkStatus.value = `正在添加标签 ${done}/${targets.length}…`;
      }
    });
    bulkTagOpen.value = false;
    await load();
    const pieces = [];
    if (updatedCount) pieces.push(`已为 ${updatedCount} 个素材添加标签`);
    if (unchanged) pieces.push(`${unchanged} 个已包含所选标签`);
    if (pieces.length) showNotice(pieces.join('，'));
    if (failures.length) {
      error.value =
        failures.length === 1 ? `添加标签失败：${failures[0]}` : `有 ${failures.length} 个素材添加标签失败：${failures.join('；')}`;
    }
  } finally {
    bulkBusy.value = false;
    bulkStatus.value = '';
  }
}

function onArchiveClick() {
  if (!selectedIds.value.length || bulkBusy.value) return;
  showNotice(`正在打包 ${selectedIds.value.length} 个素材，浏览器将自动下载 ZIP`);
}

function onKeydown(e) {
  if (e.key !== 'Escape') return;
  if (bulkBusy.value) return;
  if (deleteTarget.value) closeDelete();
  else if (bulkDeleteOpen.value) closeBulkDelete();
  else if (bulkTagOpen.value) closeBulkTag();
  else if (prefixOpen.value) closePrefix();
  else if (editTarget.value) closeEdit();
  else if (preview.value) closePreview();
  else if (selectMode.value) exitSelectMode();
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
  loadConfigMeta();
  load();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  clearTimeout(noticeTimer);
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <a class="logo" href="./" title="返回创作页"><img :src="logoUrl" alt="Tatum" /></a>
      <div class="brand-text">
        <h1>Tatum · 素材库</h1>
        <p>集中管理图片与视频素材，创作时直接选用，无需重复上传</p>
      </div>
    </div>
    <div class="topbar-right">
      <a class="ghost-btn" href="/templates" title="作图模板：复用提示词、字段与默认参数">作图模板</a>
      <a class="ghost-btn" href="/image" title="打开图片编辑器">图片编辑</a>
      <a class="ghost-btn" href="/video" title="打开视频编辑器">视频编辑</a>
      <a class="ghost-btn" href="/batch" title="批量处理文件夹">批量处理</a>
      <AuthUserButton />
    </div>
  </header>

  <main class="lib-main" @dragover.prevent="dragOver = true" @dragleave.self="dragOver = false" @drop.prevent="onDrop">
    <section class="lib-upload-strip" :class="{ 'is-drag': dragOver }">
      <p class="lib-upload-hint">
        支持 JPG / PNG / WebP 图片（≤ 25 MB）与 MP4 / MOV / WebM 视频（≤ 1 GB），也可直接拖入页面；文件仅保存在本机。
      </p>
      <div class="lib-upload-actions">
        <input
          ref="fileInput"
          type="file"
          hidden
          multiple
          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,.mp4,.mov,.m4v,.webm,.mkv,.avi,image/*,video/*"
          @change="onFilePick"
        />
        <button type="button" class="primary lib-upload-btn" :disabled="uploading" @click="openFilePicker">
          <svg class="ic"><use href="#i-upload" /></svg>
          <span>{{ uploadLabel }}</span>
        </button>
      </div>
    </section>

    <p v-if="error" class="lib-alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="lib-alert is-ok" role="status">{{ notice }}</p>

    <section class="lib-toolbar">
      <div class="lib-tabs" role="tablist" aria-label="素材分类">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeKind === tab.id"
          :class="{ active: activeKind === tab.id }"
          @click="activeKind = tab.id"
        >
          {{ tab.label }}<span>{{ tab.count }}</span>
        </button>
      </div>
      <div class="lib-toolbar-right">
        <div class="lib-search">
          <input
            v-model="keyword"
            type="search"
            placeholder="按名称、标签或提示词搜索，空格分隔多个词…"
            title="多个关键词用空格分隔，需全部命中；匹配名称、标签和生成参数（提示词/负向词/模板与字段值）；以 # 开头只搜索标签，例如：猫 #海报"
            aria-label="按名称、标签或提示词搜索素材"
          />
        </div>
        <button
          type="button"
          class="ghost-btn"
          :class="{ 'is-on': selectMode }"
          :disabled="loading || !items.length || (bulkBusy && selectMode)"
          :aria-pressed="selectMode"
          title="进入多选模式，批量下载、加前缀或删除"
          @click="toggleSelectMode"
        >
          <svg class="ic"><use href="#i-check" /></svg><span>{{ selectMode ? '退出多选' : '多选' }}</span>
        </button>
        <button type="button" class="ghost-btn" :disabled="loading || bulkBusy" @click="load">
          <svg class="ic"><use href="#i-refresh" /></svg><span>刷新</span>
        </button>
      </div>
    </section>

    <section v-if="tagList.length || activeTag" class="lib-tagbar" aria-label="按标签筛选">
      <span class="lib-tagbar-label">
        <svg class="ic"><use href="#i-tag" /></svg><span>标签</span>
      </span>
      <div class="lib-tagbar-list">
        <button
          v-for="t in tagList"
          :key="t.key"
          type="button"
          class="lib-tag-chip"
          :class="{ 'is-active': isTagActive(t.name) }"
          :aria-pressed="isTagActive(t.name)"
          :title="`只看带标签 #${t.name} 的素材（${t.count} 个）`"
          @click="toggleTagFilter(t.name)"
        >
          <span class="lib-tag-hash">#</span>{{ t.name }}<span class="lib-tag-count">{{ t.count }}</span>
        </button>
      </div>
      <button v-if="activeTag" type="button" class="lib-linkbtn" @click="activeTag = ''">清除标签筛选</button>
    </section>

    <section v-if="paramFacets.withParams || hasParamFilter" class="lib-parambar" aria-label="按生成参数筛选">
      <span class="lib-tagbar-label"><span>生成参数</span></span>
      <div class="lib-parambar-list">
        <label v-if="modeOptions.length || activeMode" class="lib-param-select">
          <span>模式</span>
          <select v-model="activeMode" aria-label="按生成模式筛选">
            <option value="">全部模式</option>
            <option v-for="m in modeOptions" :key="m.value" :value="m.value">{{ m.label }}（{{ m.count }}）</option>
          </select>
        </label>
        <label v-if="styleOptions.length || activeStyle" class="lib-param-select">
          <span>风格</span>
          <select v-model="activeStyle" aria-label="按画面风格筛选">
            <option value="">全部风格</option>
            <option v-for="s in styleOptions" :key="s.value" :value="s.value">{{ s.label }}（{{ s.count }}）</option>
          </select>
        </label>
        <label v-if="templateOptions.length || activeTemplate" class="lib-param-select">
          <span>模板</span>
          <select v-model="activeTemplate" aria-label="按作图模板筛选">
            <option value="">全部模板</option>
            <option v-for="t in templateOptions" :key="t.value" :value="t.value">{{ t.label }}（{{ t.count }}）</option>
          </select>
        </label>
        <label class="lib-param-check" title="只显示保存了生成参数、可一键复用参数的素材">
          <input v-model="onlyWithParams" type="checkbox" />
          <span>仅带生成参数（{{ paramFacets.withParams }}）</span>
        </label>
      </div>
      <button v-if="hasFilter" type="button" class="lib-linkbtn" @click="clearAllFilters">清除全部筛选</button>
    </section>

    <div v-if="selectMode" class="lib-bulkbar" role="region" aria-label="批量操作">
      <div class="lib-bulk-left">
        <span class="lib-bulk-count">已选 <b>{{ selectedIds.length }}</b> 个</span>
        <button
          type="button"
          class="lib-linkbtn"
          :disabled="!filtered.length || bulkBusy"
          @click="toggleSelectFiltered"
        >
          {{ allFilteredSelected ? `取消全选当前（${filtered.length}）` : `全选当前（${filtered.length}）` }}
        </button>
      </div>
      <div class="lib-bulk-actions">
        <button type="button" class="ghost-btn" :disabled="!selectedIds.length || bulkBusy" title="为所选素材追加标签" @click="openBulkTag">
          <svg class="ic"><use href="#i-tag" /></svg><span>加标签</span>
        </button>
        <button type="button" class="ghost-btn" :disabled="!selectedIds.length || bulkBusy" title="为所选素材名称统一加前缀" @click="openPrefix">
          <svg class="ic"><use href="#i-edit" /></svg><span>加前缀</span>
        </button>
        <a
          v-if="selectedIds.length && !bulkBusy"
          class="ghost-btn"
          :href="archiveUrl"
          title="把所选素材打包为 ZIP 下载"
          @click="onArchiveClick"
        >
          <svg class="ic"><use href="#i-download" /></svg><span>下载所选（ZIP）</span>
        </a>
        <button v-else type="button" class="ghost-btn" disabled>
          <svg class="ic"><use href="#i-download" /></svg><span>下载所选（ZIP）</span>
        </button>
        <button
          type="button"
          class="ghost-btn is-danger"
          :disabled="!selectedIds.length || bulkBusy"
          @click="askBulkDeleteOpen"
        >
          <svg class="ic"><use href="#i-trash" /></svg><span>删除所选</span>
        </button>
      </div>
      <span v-if="bulkStatus" class="lib-bulk-status" role="status">{{ bulkStatus }}</span>
    </div>

    <div class="lib-summary">
      共 {{ counts.total.count }} 个素材 · 占用 {{ formatBytes(counts.total.bytes) }}
      <span class="lib-summary-sep">|</span>
      图片 {{ counts.image.count }} 个（{{ formatBytes(counts.image.bytes) }}）
      <span class="lib-summary-sep">|</span>
      视频 {{ counts.video.count }} 个（{{ formatBytes(counts.video.bytes) }}）
    </div>

    <div v-if="loading && !items.length" class="lib-grid" aria-busy="true" aria-label="正在读取素材库">
      <article v-for="n in skeletonSlots" :key="`load-${n}`" class="lib-card is-skeleton" aria-hidden="true">
        <div class="lib-skel-thumb"></div>
        <div class="lib-card-body">
          <span class="lib-skel-line is-title"></span>
          <span class="lib-skel-line is-meta"></span>
          <span class="lib-skel-line is-actions"></span>
        </div>
      </article>
    </div>
    <div v-else-if="!items.length && !visiblePending.length" class="lib-empty">
      <svg class="ic"><use href="#i-image" /></svg>
      <b>素材库还是空的</b>
      <span>点击上方「选择图片或视频」上传，之后在创作页、图片编辑器和视频编辑器里都可以直接选择。</span>
    </div>
    <div v-else-if="!filtered.length && !visiblePending.length" class="lib-empty lib-empty-small">
      <b>{{ emptyText }}</b>
      <span v-if="activeKind !== 'all'">可以切换到「全部」查看其他分类的素材。</span>
    </div>
    <div v-else class="lib-grid">
      <article v-for="slot in visiblePending" :key="slot.key" class="lib-card is-skeleton" aria-hidden="true">
        <div class="lib-skel-thumb"></div>
        <div class="lib-card-body">
          <span class="lib-skel-line is-title"></span>
          <span class="lib-skel-line is-meta"></span>
          <span class="lib-skel-line is-actions"></span>
        </div>
      </article>
      <article
        v-for="item in filtered"
        :key="item.id"
        class="lib-card"
        :class="{ 'is-selectable': selectMode, 'is-selected': selectMode && selectedSet.has(item.id) }"
      >
        <button
          type="button"
          class="lib-thumb"
          :aria-label="selectMode ? `${selectedSet.has(item.id) ? '取消选择' : '选择'} ${item.name}` : `预览 ${item.name}`"
          :aria-pressed="selectMode ? selectedSet.has(item.id) : undefined"
          @click="selectMode ? toggleSelect(item.id) : openPreview(item)"
        >
          <img
            v-if="item.thumb && !thumbFailed[item.id]"
            :src="libraryThumbUrl(item.id, item.updatedAt)"
            :alt="item.name"
            loading="lazy"
            @error="thumbFailed[item.id] = true"
          />
          <video
            v-else-if="item.kind === 'video' && !failedMedia[item.id]"
            :src="`${libraryMediaUrl(item.id)}#t=0.1`"
            muted
            preload="metadata"
            playsinline
          ></video>
          <img
            v-else-if="item.kind === 'image'"
            :src="libraryMediaUrl(item.id)"
            :alt="item.name"
            loading="lazy"
          />
          <span v-else class="lib-thumb-fallback">
            <svg class="ic"><use href="#i-video" /></svg>
          </span>
          <span v-if="item.kind === 'video'" class="lib-play">▶</span>
          <span v-if="item.kind === 'video' && item.duration" class="lib-duration">
            {{ formatDuration(item.duration) }}
          </span>
          <span v-if="item.kind === 'video'" class="lib-kind is-video">视频</span>
          <span v-if="selectMode" class="lib-check" :class="{ on: selectedSet.has(item.id) }" aria-hidden="true">
            <svg viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </span>
        </button>
        <div class="lib-card-body">
          <b class="lib-name" :title="item.name">{{ item.name }}</b>
          <small class="lib-meta">
            <template v-if="item.width && item.height">{{ item.width }}×{{ item.height }} · </template>
            {{ formatBytes(item.size) }}
            <template v-if="item.createdAt"> · {{ formatWhen(item.createdAt) }}</template>
          </small>
          <div v-if="item.params" class="lib-param-brief" :title="paramPrompt(item) || paramBadge(item)">
            <span class="lib-param-badge">{{ paramBadge(item) || '可复用参数' }}</span>
            <span v-if="paramPrompt(item)" class="lib-param-prompt">{{ paramPrompt(item) }}</span>
          </div>
          <div v-if="item.tags && item.tags.length" class="lib-tags">
            <button
              v-for="tag in item.tags.slice(0, 3)"
              :key="tag"
              type="button"
              class="lib-tag-chip is-card"
              :class="{ 'is-active': isTagActive(tag) }"
              :title="`按标签 #${tag} 筛选`"
              @click="toggleTagFilter(tag)"
            >
              <span class="lib-tag-hash">#</span>{{ tag }}
            </button>
            <span
              v-if="item.tags.length > 3"
              class="lib-tag-more"
              :title="`其他标签：${item.tags.slice(3).map((t) => `#${t}`).join(' ')}`"
            >
              +{{ item.tags.length - 3 }}
            </span>
          </div>
          <div class="lib-actions">
            <a class="lib-act" :href="libraryDownloadUrl(item.id)" :download="item.name" title="下载到浏览器下载目录">
              <svg class="ic"><use href="#i-download" /></svg><span>下载</span>
            </a>
            <button type="button" class="lib-act" title="编辑名称与标签" @click="openEdit(item)">
              <svg class="ic"><use href="#i-edit" /></svg><span>编辑</span>
            </button>
            <button type="button" class="lib-act is-danger" title="从素材库删除" @click="askDelete(item)">
              <svg class="ic"><use href="#i-trash" /></svg><span>删除</span>
            </button>
          </div>
        </div>
      </article>
    </div>
  </main>

  <!-- 素材预览 -->
  <Teleport to="body">
    <div v-if="preview" class="lib-modal-mask" role="dialog" aria-modal="true" :aria-label="preview.name" @click.self="closePreview">
      <div class="lib-preview-panel" :class="{ 'has-params': previewInfo }">
        <header class="lib-modal-head">
          <div class="lib-modal-title">
            <b :title="preview.name">{{ preview.name }}</b>
            <small>
              <template v-if="preview.width && preview.height">{{ preview.width }}×{{ preview.height }} · </template>
              <template v-if="preview.kind === 'video' && preview.duration">{{ formatDuration(preview.duration) }} · </template>
              {{ formatBytes(preview.size) }} · {{ formatWhen(preview.createdAt) }}
            </small>
            <div v-if="preview.tags && preview.tags.length" class="lib-tags lib-preview-tags">
              <span v-for="tag in preview.tags" :key="tag" class="lib-tag-chip is-static">
                <span class="lib-tag-hash">#</span>{{ tag }}
              </span>
            </div>
          </div>
          <button type="button" class="lib-modal-close" aria-label="关闭预览" @click="closePreview">
            <svg class="ic"><use href="#i-close" /></svg>
          </button>
        </header>
        <div class="lib-preview-stage">
          <img v-if="preview.kind === 'image'" :src="libraryMediaUrl(preview.id)" :alt="preview.name" />
          <video v-else :key="preview.id" :src="libraryMediaUrl(preview.id)" controls autoplay playsinline></video>
        </div>
        <section v-if="previewInfo" class="lib-preview-params" aria-label="生成参数">
          <div class="lib-param-head">
            <b>生成参数</b>
            <span>入库时随素材保存，可在创作页一键回填</span>
          </div>
          <div v-if="previewInfo.prompt" class="lib-param-block">
            <div class="lib-param-block-head">
              <span>提示词</span>
              <button type="button" class="lib-linkbtn" @click="copyPreviewText(previewInfo.prompt, '提示词')">复制</button>
            </div>
            <p class="lib-param-text">{{ previewInfo.prompt }}</p>
          </div>
          <div v-if="previewInfo.negative" class="lib-param-block">
            <div class="lib-param-block-head">
              <span>负向提示词</span>
              <button type="button" class="lib-linkbtn" @click="copyPreviewText(previewInfo.negative, '负向提示词')">复制</button>
            </div>
            <p class="lib-param-text">{{ previewInfo.negative }}</p>
          </div>
          <div v-if="previewInfo.promptFinal" class="lib-param-block">
            <div class="lib-param-block-head">
              <span>最终提示词（含模板/Skill 组装）</span>
              <button type="button" class="lib-linkbtn" @click="copyPreviewText(previewInfo.promptFinal, '最终提示词')">复制</button>
            </div>
            <p class="lib-param-text is-muted">{{ previewInfo.promptFinal }}</p>
          </div>
          <div v-if="previewInfo.template" class="lib-param-template">
            <div class="lib-param-block-head">
              <span>作图模板字段</span>
              <b>{{ previewInfo.template.name }} · v{{ previewInfo.template.version }}</b>
            </div>
            <div class="lib-param-template-values">
              <div v-for="[k, v] in previewInfo.template.entries" :key="k">
                <span>{{ k }}</span><b>{{ v }}</b>
              </div>
            </div>
          </div>
          <div class="lib-param-rows">
            <div v-for="[k, v] in previewInfo.rows" :key="k"><span>{{ k }}</span><b>{{ v }}</b></div>
          </div>
        </section>
        <footer class="lib-modal-foot">
          <span class="lib-modal-tip">素材保存在本机，可被创作页与编辑器直接引用。</span>
          <div class="lib-modal-actions">
            <a
              v-if="preview.params"
              class="lib-act is-primary"
              :href="reuseHref(preview)"
              title="把这组生成参数回填到创作页表单（原参考图不会保存）"
            >
              <svg class="ic"><use href="#i-refresh" /></svg><span>复用参数到创作页</span>
            </a>
            <button type="button" class="lib-act" title="编辑名称与标签" @click="openEdit(preview)">
              <svg class="ic"><use href="#i-edit" /></svg><span>编辑名称与标签</span>
            </button>
            <a class="lib-act" :href="libraryDownloadUrl(preview.id)" :download="preview.name">
              <svg class="ic"><use href="#i-download" /></svg><span>下载</span>
            </a>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>

  <!-- 编辑素材信息（名称与标签） -->
  <Teleport to="body">
    <div v-if="editTarget" class="lib-modal-mask" role="dialog" aria-modal="true" aria-label="编辑素材信息" @click.self="closeEdit">
      <form class="lib-dialog" @submit.prevent="submitEdit">
        <h3>编辑素材信息</h3>
        <p>名称只改显示名，不会移动或改写素材文件；未填写扩展名时会自动保留原扩展名。标签用于素材库与选择器筛选。</p>
        <label class="lib-field-label" for="lib-edit-name">名称</label>
        <input id="lib-edit-name" v-model="editName" type="text" maxlength="120" placeholder="输入素材名称" autofocus :disabled="editing" />
        <div class="lib-field-head">
          <span class="lib-field-label">标签</span>
          <small>回车或逗号添加，点击已有标签可快速加入</small>
        </div>
        <TagEditor ref="editTagEditor" v-model="editTags" :suggestions="allTagNames" :disabled="editing" />
        <div v-if="editTarget.params" class="lib-param-edit">
          <div>
            <span class="lib-field-label">生成参数</span>
            <small>已保存，可用于素材库反查与「复用参数到创作页」。</small>
          </div>
          <button
            type="button"
            class="lib-act is-danger"
            :disabled="editing || clearParamsBusy"
            title="移除这组生成参数，不影响图片、名称与标签"
            @click="clearItemParams"
          >
            <svg class="ic"><use href="#i-trash" /></svg><span>{{ clearParamsBusy ? '清除中…' : '清除参数' }}</span>
          </button>
        </div>
        <p v-if="editError" class="lib-dialog-error" role="alert">{{ editError }}</p>
        <div class="lib-dialog-actions">
          <button type="button" class="ghost-btn" :disabled="editing" @click="closeEdit">取消</button>
          <button type="submit" class="primary" :disabled="editing">{{ editing ? '保存中…' : '保存' }}</button>
        </div>
      </form>
    </div>
  </Teleport>

  <!-- 删除确认 -->
  <Teleport to="body">
    <div v-if="deleteTarget" class="lib-modal-mask" role="dialog" aria-modal="true" aria-label="删除素材" @click.self="closeDelete">
      <div class="lib-dialog">
        <h3>删除这个素材？</h3>
        <p>
          将从素材库移除「<b>{{ deleteTarget.name }}</b>」及其缩略图，删除后无法恢复；不会影响已经生成的作品和其他文件夹里的原文件。
        </p>
        <p v-if="deleteError" class="lib-dialog-error" role="alert">{{ deleteError }}</p>
        <div class="lib-dialog-actions">
          <button type="button" class="ghost-btn" :disabled="deleting" @click="closeDelete">取消</button>
          <button type="button" class="lib-danger-btn" :disabled="deleting" @click="confirmDelete">
            {{ deleting ? '正在删除…' : '确认删除' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 批量删除确认 -->
  <Teleport to="body">
    <div v-if="bulkDeleteOpen" class="lib-modal-mask" role="dialog" aria-modal="true" aria-label="批量删除素材" @click.self="closeBulkDelete">
      <div class="lib-dialog">
        <h3>删除选中的 {{ selectedIds.length }} 个素材？</h3>
        <p>将从素材库移除所选素材及其缩略图，删除后无法恢复；不会影响已经生成的作品和其他文件夹里的原文件。</p>
        <div class="lib-dialog-actions">
          <button type="button" class="ghost-btn" :disabled="bulkBusy" @click="closeBulkDelete">取消</button>
          <button type="button" class="lib-danger-btn" :disabled="bulkBusy" @click="confirmBulkDelete">
            {{ bulkBusy ? bulkStatus || '正在删除…' : '确认删除' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 批量加标签 -->
  <Teleport to="body">
    <div v-if="bulkTagOpen" class="lib-modal-mask" role="dialog" aria-modal="true" aria-label="批量添加标签" @click.self="closeBulkTag">
      <form class="lib-dialog" @submit.prevent="confirmBulkTag">
        <h3>为 {{ selectedIds.length }} 个素材添加标签</h3>
        <p>标签会追加到每个素材的现有标签上，不覆盖原有标签；单个素材最多 {{ LIBRARY_MAX_TAGS }} 个标签，已达上限的素材会跳过并在结果里说明。</p>
        <TagEditor
          ref="bulkTagEditor"
          v-model="bulkTagValues"
          :suggestions="allTagNames"
          :disabled="bulkBusy"
          placeholder="输入标签后回车或逗号添加"
        />
        <p v-if="bulkTagError" class="lib-dialog-error" role="alert">{{ bulkTagError }}</p>
        <div class="lib-dialog-actions">
          <button type="button" class="ghost-btn" :disabled="bulkBusy" @click="closeBulkTag">取消</button>
          <button type="submit" class="primary" :disabled="bulkBusy">{{ bulkBusy ? bulkStatus || '正在添加…' : '确认添加' }}</button>
        </div>
      </form>
    </div>
  </Teleport>

  <!-- 批量加前缀 -->
  <Teleport to="body">
    <div v-if="prefixOpen" class="lib-modal-mask" role="dialog" aria-modal="true" aria-label="批量添加前缀" @click.self="closePrefix">
      <form class="lib-dialog" @submit.prevent="confirmPrefix">
        <h3>为 {{ selectedIds.length }} 个素材加前缀</h3>
        <p>统一加在现有名称前面，例如「SKU-」加在原名称之前；文件内容与扩展名不变。</p>
        <input
          v-model="prefixValue"
          type="text"
          maxlength="40"
          placeholder="输入前缀，例如 2026-"
          autofocus
          :disabled="bulkBusy"
        />
        <small v-if="selectedItems[0]" class="lib-prefix-sample">
          示例：{{ selectedItems[0].name }} → {{ prefixValue.trim() || '前缀' }}{{ selectedItems[0].name }}
        </small>
        <p v-if="prefixError" class="lib-dialog-error" role="alert">{{ prefixError }}</p>
        <div class="lib-dialog-actions">
          <button type="button" class="ghost-btn" :disabled="bulkBusy" @click="closePrefix">取消</button>
          <button type="submit" class="primary" :disabled="bulkBusy">
            {{ bulkBusy ? bulkStatus || '正在处理…' : '确认添加' }}
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<style scoped>
.lib-main {
  max-width: 1280px;
  margin: 0 auto;
  padding: 24px 22px 64px;
}
.lib-upload-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 24px;
}
.lib-upload-hint {
  flex: 1 1 320px;
  min-width: 0;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: #7b8194;
  transition: color 0.15s ease;
}
.lib-upload-strip.is-drag .lib-upload-hint {
  color: #3c6f15;
}
.lib-upload-actions {
  display: flex;
  align-items: center;
  flex: none;
}
.lib-upload-btn {
  height: 38px;
  padding: 0 16px;
}
/* 素材卡片预加载骨架：上传中与首次读取时占位，加载完成后由真实卡片替换 */
.lib-card.is-skeleton {
  pointer-events: none;
}
.lib-card.is-skeleton:hover {
  border-color: #e4e8f0;
  box-shadow: 0 2px 8px rgba(20, 26, 45, 0.03);
  transform: none;
}
.lib-skel-thumb,
.lib-skel-line {
  background: linear-gradient(90deg, #eef0f6 25%, #f8f9fc 37%, #eef0f6 63%);
  background-size: 400% 100%;
  animation: lib-shimmer 1.3s ease-in-out infinite;
}
.lib-skel-thumb {
  width: 100%;
  aspect-ratio: 4 / 3;
}
.lib-skel-line {
  display: block;
  height: 11px;
  border-radius: 6px;
}
.lib-skel-line.is-title {
  width: 62%;
  height: 12px;
}
.lib-skel-line.is-meta {
  width: 82%;
}
.lib-skel-line.is-actions {
  width: 55%;
  height: 26px;
  margin-top: 6px;
  border-radius: 7px;
}
@keyframes lib-shimmer {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: 0 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .lib-skel-thumb,
  .lib-skel-line {
    animation: none;
    background: #eef0f6;
  }
}
.lib-alert {
  margin: 14px 0 0;
  padding: 10px 13px;
  border-radius: 10px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37;
  font-size: 12.5px;
}
.lib-alert.is-ok {
  background: #f2f9ea;
  border-color: #cfe4bb;
  color: #3c6f15;
}
.lib-toolbar-right .ghost-btn.is-on {
  color: #3c6f15;
  border-color: rgba(79, 143, 33, 0.45);
  background: #f1f8e9;
}
.lib-bulkbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 11px;
  background: #f1f3f7;
  border: 1px solid #dde2ec;
  font-size: 12.5px;
  color: #4a5164;
}
.lib-bulk-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.lib-bulk-count b {
  color: #3c6f15;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.lib-linkbtn {
  padding: 0;
  border: none;
  background: none;
  color: #3c6f15;
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
}
.lib-linkbtn:hover:not(:disabled) {
  text-decoration: underline;
}
.lib-linkbtn:disabled {
  opacity: 0.5;
  cursor: default;
}
.lib-bulk-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-left: auto;
}
.lib-bulk-actions .ghost-btn {
  height: 32px;
}
.lib-bulk-actions .ghost-btn.is-danger {
  color: #b02a37;
  border-color: #f0cfd4;
  background: #fff;
}
.lib-bulk-actions .ghost-btn.is-danger:hover:not(:disabled) {
  background: #fff3f4;
  border-color: #e8b6be;
  color: #981e2b;
}
.lib-bulk-status {
  flex: 1 1 100%;
  font-size: 12px;
  color: #6b7186;
  font-variant-numeric: tabular-nums;
}
.lib-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 22px;
}
.lib-tabs {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: 11px;
  background: #eceef4;
  border: 1px solid #e2e5ee;
}
.lib-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #6b7186;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.lib-tabs button span {
  min-width: 18px;
  padding: 1px 5px;
  border-radius: 99px;
  background: rgba(31, 36, 48, 0.07);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.lib-tabs button:hover {
  color: #2a2f3d;
}
.lib-tabs button.active {
  background: #fff;
  color: #3c6f15;
  box-shadow: 0 1px 4px rgba(20, 26, 45, 0.1);
}
.lib-tabs button.active span {
  background: #e3f0d8;
  color: #3c6f15;
}
.lib-toolbar-right {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1 1 auto;
  justify-content: flex-end;
}
.lib-search {
  flex: 0 1 260px;
  min-width: 150px;
}
.lib-search input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  background: #fff;
  font-size: 12.5px;
  color: #1f2430;
  outline: none;
  box-sizing: border-box;
}
.lib-search input:focus {
  border-color: rgba(79, 143, 33, 0.55);
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.lib-summary {
  margin: 12px 2px 16px;
  font-size: 12px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
}
.lib-summary-sep {
  margin: 0 6px;
  color: #cfd4e0;
}
.lib-tagbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-top: 12px;
  padding: 8px 12px;
  border: 1px solid #e3e6ef;
  border-radius: 11px;
  background: #fafbfe;
}
.lib-tagbar-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 12px;
  font-weight: 550;
  color: #6b7186;
}
.lib-tagbar-label .ic {
  width: 14px;
  height: 14px;
}
.lib-tagbar-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}
.lib-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  max-width: 100%;
  height: 24px;
  padding: 0 8px;
  border: 1px solid #e0e3ec;
  border-radius: 999px;
  background: #fff;
  color: #5a6073;
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  box-sizing: border-box;
}
.lib-tag-chip:hover {
  border-color: rgba(79, 143, 33, 0.45);
  color: #3c6f15;
  background: #f4faf0;
}
.lib-tag-chip.is-active {
  border-color: #4f8f21;
  background: #eff7e6;
  color: #37660f;
  font-weight: 550;
}
.lib-tag-hash {
  opacity: 0.6;
  margin-right: 1px;
}
.lib-tag-count {
  margin-left: 5px;
  padding: 0 4px;
  border-radius: 99px;
  background: #eef0f6;
  color: #6b7186;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.lib-tag-chip.is-active .lib-tag-count {
  background: #dceecb;
  color: #37660f;
}
.lib-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.lib-tag-chip.is-card {
  height: 20px;
  padding: 0 6px;
  border-color: #e6e9f1;
  background: #f7f8fc;
  color: #5f6780;
  font-size: 10.5px;
}
.lib-tag-chip.is-card:hover {
  border-color: rgba(79, 143, 33, 0.45);
  background: #f1f8e9;
  color: #3c6f15;
}
.lib-tag-chip.is-card.is-active {
  border-color: #4f8f21;
  background: #eff7e6;
  color: #37660f;
}
.lib-tag-more {
  flex: none;
  padding: 0 2px;
  font-size: 10.5px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
}
.lib-tag-chip.is-static {
  cursor: default;
  background: #f7f8fc;
  color: #5a6073;
}
.lib-tag-chip.is-static:hover {
  border-color: #e0e3ec;
  background: #f7f8fc;
  color: #5a6073;
}
.lib-preview-tags {
  flex-basis: 100%;
  margin-top: 4px;
}
.lib-field-label {
  display: block;
  margin: 0 0 5px;
  font-size: 12px;
  font-weight: 550;
  color: #4a5164;
}
.lib-field-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 0 5px;
}
.lib-field-head .lib-field-label {
  margin: 0;
}
.lib-field-head small {
  font-size: 11px;
  color: #8a90a2;
}
.lib-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 66px 20px;
  background: #fff;
  border: 1px solid #e7eaf2;
  border-radius: 15px;
  color: #8a90a2;
  font-size: 12.5px;
  text-align: center;
}
.lib-empty > .ic {
  width: 30px;
  height: 30px;
  color: #b5bbca;
}
.lib-empty b {
  font-size: 14px;
  font-weight: 600;
  color: #3c4254;
}
.lib-empty-small {
  padding: 42px 20px;
}
.lib-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(215px, 1fr));
  gap: 16px;
}
.lib-card {
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid #e4e8f0;
  border-radius: 13px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgba(20, 26, 45, 0.03);
  transition: box-shadow 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}
.lib-card:hover {
  border-color: #d0d7e5;
  box-shadow: 0 8px 22px rgba(20, 26, 45, 0.08);
  transform: translateY(-1px);
}
.lib-card.is-selectable .lib-thumb {
  cursor: pointer;
}
.lib-card.is-selected {
  border-color: #4f8f21;
  box-shadow: 0 0 0 2px rgba(79, 143, 33, 0.16);
}
.lib-check {
  position: absolute;
  right: 8px;
  top: 8px;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.92);
  border: 1.5px solid #c8cddb;
  color: transparent;
  box-shadow: 0 1px 4px rgba(20, 26, 45, 0.12);
  pointer-events: none;
  transition: 0.14s ease;
}
.lib-check svg {
  width: 13px;
  height: 13px;
}
.lib-check.on {
  background: #4f8f21;
  border-color: #4f8f21;
  color: #fff;
}
.lib-thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 4 / 3;
  padding: 0;
  border: none;
  background: repeating-conic-gradient(#f0f1f5 0% 25%, #fafbfd 0% 50%) 50% / 16px 16px;
  overflow: hidden;
  cursor: zoom-in;
}
.lib-thumb img,
.lib-thumb video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.lib-thumb-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #b5bbca;
}
.lib-thumb-fallback .ic {
  width: 30px;
  height: 30px;
}
.lib-play {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(15, 19, 30, 0.56);
  color: #fff;
  font-size: 13px;
  padding-left: 2px;
  pointer-events: none;
}
.lib-duration {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(15, 19, 30, 0.66);
  color: #fff;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.lib-kind {
  position: absolute;
  left: 8px;
  top: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  pointer-events: none;
}
.lib-kind.is-video {
  background: rgba(31, 36, 48, 0.72);
  color: #fff;
}
.lib-card-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px 11px;
  min-width: 0;
}
.lib-name {
  font-size: 12.5px;
  font-weight: 600;
  color: #232733;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib-meta {
  font-size: 11px;
  color: #8a90a2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed #e9ecf3;
}
.lib-act {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 7px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #6b7186;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  text-decoration: none;
}
.lib-act .ic {
  width: 14px;
  height: 14px;
}
.lib-act:hover {
  background: #f1f3f8;
  color: #2a2f3d;
}
.lib-act.is-danger:hover {
  background: #fff1f2;
  color: #b02a37;
}
.lib-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(18, 22, 34, 0.5);
  backdrop-filter: blur(2px);
}
.lib-preview-panel {
  width: min(920px, 100%);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  background: #f1f3f7;
  border: 1px solid #dde2ec;
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 24px 64px rgba(20, 26, 45, 0.28);
  color: #1f2430;
}
.lib-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 15px 18px 12px;
}
.lib-modal-title {
  display: flex;
  flex-direction: row;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
}
.lib-modal-title b {
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib-modal-title small {
  font-size: 11.5px;
  color: #7b8194;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.lib-modal-close {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  background: #e5e9f1;
  color: #4a5164;
  cursor: pointer;
}
.lib-modal-close:hover {
  background: #d9dfea;
  color: #1f2430;
}
.lib-preview-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 18px;
  overflow: hidden;
  background: #e4e8f0;
}
.lib-preview-stage img,
.lib-preview-stage video {
  max-width: 100%;
  max-height: 64vh;
  object-fit: contain;
  border-radius: 8px;
  display: block;
}
.lib-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px 14px;
  background: #f1f3f7;
  border-top: 1px solid #e2e6ef;
}
.lib-preview-panel .lib-act {
  color: #4a5164;
  border: 1px solid #d5dae6;
  background: #fff;
}
.lib-preview-panel .lib-act:hover {
  background: #e8ebf2;
  color: #1f2430;
}
.lib-preview-panel .ghost-btn {
  background: #fff;
  color: #3c4254;
  border-color: #d5dae6;
}
.lib-modal-tip {
  font-size: 11.5px;
  color: #7b8194;
}
.lib-modal-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.lib-dialog {
  width: min(460px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  padding: 20px 22px 18px;
  background: #fff;
  border-radius: 15px;
  box-shadow: 0 24px 60px rgba(10, 13, 22, 0.28);
  color: #1f2430;
  box-sizing: border-box;
}
.lib-dialog h3 {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 650;
}
.lib-dialog p {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #6b7186;
}
.lib-dialog p b {
  color: #2a2f3d;
  word-break: break-all;
}
.lib-dialog input[type='text'] {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: 1px solid #d9dce6;
  border-radius: 9px;
  font-size: 13px;
  color: #1f2430;
  outline: none;
  box-sizing: border-box;
}
.lib-dialog input[type='text']:focus {
  border-color: rgba(79, 143, 33, 0.55);
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.lib-prefix-sample {
  display: block;
  margin: 8px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: #7b8194;
  word-break: break-all;
}
.lib-dialog-error {
  margin: 10px 0 0 !important;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fff3f4;
  border: 1px solid #f3c9ce;
  color: #b02a37 !important;
  font-size: 12px !important;
}
.lib-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.lib-dialog-actions .primary {
  height: 34px;
  padding: 0 16px;
}
.lib-danger-btn {
  height: 34px;
  padding: 0 16px;
  border: none;
  border-radius: 9px;
  background: #c5313f;
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.lib-danger-btn:hover:not(:disabled) {
  background: #af2835;
}
.lib-danger-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
/* 生成参数筛选与展示 */
.lib-parambar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-top: 10px;
  padding: 8px 12px;
  border: 1px solid #e3e6ef;
  border-radius: 11px;
  background: #fafbfe;
}
.lib-parambar-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  flex: 1 1 auto;
  min-width: 0;
}
.lib-param-select {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #6b7186;
  white-space: nowrap;
}
.lib-param-select select {
  height: 28px;
  max-width: 220px;
  padding: 0 8px;
  border: 1px solid #d9dce6;
  border-radius: 8px;
  background: #fff;
  color: #3c4254;
  font-size: 12px;
  font-family: inherit;
  outline: none;
  cursor: pointer;
}
.lib-param-select select:focus {
  border-color: rgba(79, 143, 33, 0.55);
  box-shadow: 0 0 0 3px rgba(79, 143, 33, 0.1);
}
.lib-param-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: #6b7186;
  cursor: pointer;
  white-space: nowrap;
}
.lib-param-check input {
  margin: 0;
  accent-color: #4f8f21;
}
.lib-param-brief {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.4;
}
.lib-param-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: #eef5e6;
  color: #3c6f15;
  font-size: 10.5px;
  font-weight: 550;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib-param-prompt {
  flex: 1 1 auto;
  min-width: 0;
  color: #6b7186;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib-preview-params {
  flex: 0 1 auto;
  max-height: 34vh;
  overflow-y: auto;
  padding: 11px 18px 12px;
  background: #fff;
  border-top: 1px solid #e2e6ef;
  font-size: 12px;
  color: #3c4254;
}
.lib-preview-panel.has-params .lib-preview-stage img,
.lib-preview-panel.has-params .lib-preview-stage video {
  max-height: 42vh;
}
.lib-param-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.lib-param-head b {
  font-size: 12.5px;
  font-weight: 600;
  color: #232733;
}
.lib-param-head span {
  font-size: 11px;
  color: #8a90a2;
}
.lib-param-block {
  margin-top: 7px;
}
.lib-param-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: #6b7186;
}
.lib-param-block-head b {
  color: #3c4254;
  font-weight: 600;
}
.lib-param-text {
  margin: 3px 0 0;
  padding: 7px 9px;
  max-height: 96px;
  overflow-y: auto;
  border: 1px solid #e6e9f1;
  border-radius: 8px;
  background: #f8f9fc;
  color: #2a2f3d;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.lib-param-text.is-muted {
  color: #6b7186;
}
.lib-param-template {
  margin-top: 8px;
}
.lib-param-template-values {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  margin-top: 4px;
}
.lib-param-template-values > div {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 7px;
  background: #f3f5f9;
  font-size: 11px;
  color: #5a6073;
}
.lib-param-template-values span {
  color: #8a90a2;
}
.lib-param-template-values b {
  color: #353b4a;
  font-weight: 550;
}
.lib-param-rows {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 4px 14px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed #e7eaf2;
}
.lib-param-rows > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 11.5px;
}
.lib-param-rows span {
  flex: 0 0 auto;
  color: #8a90a2;
}
.lib-param-rows b {
  min-width: 0;
  color: #353b4a;
  font-weight: 550;
  text-align: right;
  word-break: break-word;
}
.lib-param-edit {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  padding: 9px 11px;
  border: 1px solid #e3e6ef;
  border-radius: 10px;
  background: #fafbfe;
}
.lib-param-edit > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.lib-param-edit small {
  font-size: 11px;
  color: #8a90a2;
}
.lib-preview-panel .lib-act.is-primary {
  background: #4f8f21;
  border-color: #4f8f21;
  color: #fff;
  font-weight: 550;
}
.lib-preview-panel .lib-act.is-primary:hover {
  background: #447d1c;
  color: #fff;
}
@media (max-width: 760px) {
  .lib-main {
    padding: 18px 14px 48px;
  }
  .lib-grid {
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 12px;
  }
  .lib-modal-tip {
    display: none;
  }
  .lib-toolbar-right {
    width: 100%;
    justify-content: flex-start;
  }
}
</style>
