<script setup>
import { computed, onMounted, onBeforeUnmount, reactive, ref, watch, nextTick } from 'vue';
import logo from '../../tatum-logo.png';
import LibraryPicker from '../shared/LibraryPicker.vue';
import { libraryItemToFile } from '../library-api.js';
import { mediaUrl, uploadVideoAsset, videoApi } from './api.js';
import AuthUserButton from '../auth/AuthUserButton.vue';
import { currentUserId } from '../auth.js';

const clips = ref([]), assets = ref([]), selected = ref(0), tab = ref('clip'), player = ref(null);
const uploading = ref(false), starting = ref(false), error = ref(''), notice = ref(''), available = ref(true), job = ref(null), rendered = ref(null);
const fileInput = ref(null), musicInput = ref(null), showLibrary = ref(false), cursor = ref(0), libraryOpen = ref(false);
const options = reactive({ ratio: 'source', fit: 'pad', resolution: 720, quality: 'standard', bgm: '', musicVolume: 0.3, texts: [] });
const current = computed(() => clips.value[selected.value]);
const busy = computed(() => starting.value || ['queued', 'running'].includes(job.value?.status));
const total = computed(() => clips.value.reduce((s, c) => s + Math.max(0, c.end - c.start) / c.speed, 0));
const music = computed(() => assets.value.find(a => a.id === options.bgm));
const outputs = computed(() => assets.value.filter(a => a.output));
const ratio = computed(() => {
  if (options.ratio !== 'source') return options.ratio.replace(':', '/');
  const c = clips.value[0];
  return c ? (c.rotate % 180 ? `${c.height}/${c.width}` : `${c.width}/${c.height}`) : '16/9';
});
const clipStyle = computed(() => ({ objectFit: options.fit === 'crop' ? 'cover' : 'contain', transform: `rotate(${current.value?.rotate || 0}deg) scaleX(${current.value?.flip ? -1 : 1})` }));
const time = n => `${Math.floor((n || 0) / 60).toString().padStart(2, '0')}:${((n || 0) % 60).toFixed(1).padStart(4, '0')}`;
const roundSeconds = n => Math.round((Number(n) || 0) * 100) / 100;
let pollTimer, saveTimer;
const draftKey = () => `tatum-video-editor-v1:${currentUserId()}`;
function saveDraft() {
  try { localStorage.setItem(draftKey(), JSON.stringify({ clips: clips.value, options, jobId: job.value?.id })); }
  catch { /* Editing still works if browser storage is disabled. */ }
}
watch([clips, options, job], () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveDraft, 250); }, { deep: true });
watch([clips, options], () => { rendered.value = null; }, { deep: true });
function addAsset(a) {
  if (a.kind !== 'video') return;
  if (clips.value.length >= 30) { error.value = '最多添加 30 个片段'; return; }
  clips.value.push({ ...a, duration: roundSeconds(a.duration), key: crypto.randomUUID(), start: 0, end: roundSeconds(a.duration), speed: 1, volume: 1, rotate: 0, flip: false });
  selected.value = clips.value.length - 1;
  rendered.value = null;
}
async function importFiles(files, forMusic = false) {
  uploading.value = true; error.value = '';
  try {
    for (const f of Array.from(files || [])) {
      if (f.size > 2 * 1024 ** 3) throw new Error('单个文件不能超过 2 GB');
      const a = await uploadVideoAsset(f, f.name); assets.value.unshift(a);
      if (forMusic) { if (!a.audio) throw new Error('配乐文件中没有音轨'); options.bgm = a.id; break; }
      if (a.kind !== 'video') throw new Error('请选择视频文件；音频请通过“添加配乐”导入');
      addAsset(a);
    }
  } catch (e) { error.value = e.message; }
  finally { uploading.value = false; if (fileInput.value) fileInput.value.value = ''; if (musicInput.value) musicInput.value.value = ''; }
}
async function onLibraryPick(items) {
  libraryOpen.value = false;
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return;
  uploading.value = true; error.value = '';
  try {
    for (const item of list) {
      const picked = await libraryItemToFile(item);
      const a = await uploadVideoAsset(picked, picked.name);
      if (!assets.value.some(x => x.id === a.id)) assets.value.unshift(a);
      addAsset(a);
    }
  } catch (e) { error.value = e.message; }
  finally { uploading.value = false; }
}
function move(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= clips.value.length) return;
  [clips.value[index], clips.value[target]] = [clips.value[target], clips.value[index]];
  selected.value = target;
}
function remove(index) { clips.value.splice(index, 1); selected.value = Math.max(0, Math.min(selected.value, clips.value.length - 1)); }
function duplicate(index) { if (clips.value.length < 30) clips.value.splice(index + 1, 0, { ...clips.value[index], key: crypto.randomUUID() }); }
function select(index) { selected.value = index; rendered.value = null; }
function syncPlayer() {
  if (!player.value || !current.value || rendered.value) return;
  player.value.playbackRate = current.value.speed;
  player.value.volume = Math.min(1, current.value.volume);
  player.value.currentTime = current.value.start;
}
watch(() => [current.value?.key, current.value?.speed, current.value?.volume, current.value?.start, current.value?.end], () => nextTick(syncPlayer));
function tick() {
  if (!player.value) return;
  cursor.value = player.value.currentTime;
  if (!rendered.value && current.value && cursor.value >= current.value.end) { player.value.pause(); player.value.currentTime = current.value.start; }
}
function addText() { if (options.texts.length < 10) options.texts.push({ text: '', start: 0, end: Number(total.value.toFixed(2)), position: 'bottom', size: 36, color: '#ffffff' }); }
async function poll() {
  try {
    job.value = await videoApi(`exports/${job.value.id}`);
    if (job.value.status === 'done') {
      if (!assets.value.some(a => a.id === job.value.result.id)) assets.value.unshift(job.value.result);
      rendered.value = job.value.result;
      notice.value = '导出完成，文件已保存在本机，可下载或继续编辑。';
    } else if (job.value.status === 'error') error.value = job.value.error;
    if (busy.value) pollTimer = setTimeout(poll, 800);
  } catch (e) { error.value = e.message; job.value = null; }
}
async function exportVideo(preview = false) {
  if (busy.value) return;
  starting.value = true;
  error.value = ''; notice.value = '';
  try {
    job.value = await videoApi('exports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clips: clips.value, ...options, resolution: preview ? 360 : options.resolution }) });
    void poll();
  } catch (e) { error.value = e.message; }
  finally { starting.value = false; }
}
async function cancel() { try { job.value = await videoApi(`exports/${job.value.id}`, { method: 'DELETE' }); } catch (e) { error.value = e.message; } }
function newProject() { if (busy.value) return; clips.value = []; selected.value = 0; options.texts = []; options.bgm = ''; job.value = null; rendered.value = null; notice.value = '已新建项目，素材库和导出记录仍然保留。'; }
onMounted(async () => {
  try {
    available.value = (await videoApi('capabilities')).available;
    assets.value = (await videoApi('assets')).assets;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey()) || 'null');
      if (d) {
        clips.value = (d.clips || []).filter(c => assets.value.some(a => a.id === c.id)).map(c => ({ ...c, start: roundSeconds(c.start), end: roundSeconds(c.end), duration: roundSeconds(c.duration) }));
        Object.assign(options, d.options);
        if (d.jobId) { job.value = { id: d.jobId, status: 'queued' }; void poll(); }
      }
    } catch { /* Ignore an invalid local draft. */ }
    const id = new URLSearchParams(location.search).get('asset');
    if (id) { const a = assets.value.find(a => a.id === id); if (a) addAsset(a); else error.value = '未找到传入的视频素材'; history.replaceState(null, '', '/video'); }
  } catch (e) { error.value = e.message; }
});
onBeforeUnmount(() => { clearTimeout(pollTimer); clearTimeout(saveTimer); saveDraft(); });
</script>

<template>
  <header class="topbar">
    <a class="brand ve-brand" href="/"><img :src="logo" class="logo" alt="Tatum" /><div class="brand-text"><h1>Tatum</h1><p>视频编辑 · 让创作再进一步</p></div></a>
    <div class="ve-topbar-actions">
      <AuthUserButton />
      <button class="ve-button" :disabled="busy" @click="newProject">新建项目</button>
      <button class="ve-button" @click="showLibrary = !showLibrary">素材与导出 {{ assets.length }}</button>
      <button class="ve-button ve-primary" :disabled="uploading" @click="fileInput.click()">{{ uploading ? '正在导入…' : '＋ 导入视频' }}</button>
    </div>
  </header>
  <main class="ve-shell" @dragover.prevent @drop.prevent="!uploading && importFiles($event.dataTransfer.files)">
    <input ref="fileInput" hidden type="file" accept="video/*,.mkv,.avi,.mov,.m4v" multiple @change="importFiles($event.target.files)" />
    <input ref="musicInput" hidden type="file" accept="audio/*" @change="importFiles($event.target.files, true)" />
    <p v-if="!available" class="ve-alert">视频引擎尚未安装，请安装项目依赖，或使用带有 bin 目录的完整安装包。</p>
    <p v-if="error" class="ve-alert" role="alert">{{ error }}<button aria-label="关闭错误" @click="error = ''">×</button></p>
    <p v-if="notice" class="ve-notice" role="status">{{ notice }}</p>
    <section v-if="showLibrary" class="ve-library ve-card"><h3>本机素材与导出记录</h3><div class="ve-library-grid"><article v-for="a in assets" :key="a.id" class="ve-library-item"><video v-if="a.kind === 'video'" :src="mediaUrl(a.id) + '#t=0.1'" preload="metadata" muted /><div><b>{{ a.name }}</b><small>{{ a.output ? '已导出 · ' : '' }}{{ time(a.duration) }} · {{ (a.bytes / 1024 ** 2).toFixed(1) }} MB</small></div><button v-if="a.kind === 'video'" class="ve-button" @click="addAsset(a)">添加</button><button v-else class="ve-button" @click="options.bgm = a.id">配乐</button><a v-if="a.output" class="ve-button" :href="`/api/video/assets/${a.id}/download`">下载</a></article></div></section>
    <div class="ve-workspace">
      <section class="ve-card ve-preview-card">
        <div class="ve-panel-head"><h3>{{ rendered ? '导出成片' : '片段预览' }}</h3><button v-if="rendered && current" class="ve-button" @click="rendered = null">返回编辑</button></div>
        <div class="ve-preview">
          <div v-if="current || rendered" class="ve-canvas" :style="{ aspectRatio: rendered ? `${rendered.width}/${rendered.height}` : ratio }"><video :key="rendered?.id || current?.key" ref="player" :src="mediaUrl(rendered?.id || current.id)" controls playsinline preload="metadata" :style="rendered ? {} : clipStyle" @loadedmetadata="syncPlayer" @timeupdate="tick" /></div>
          <button v-else class="ve-empty" @click="fileInput.click()"><span class="ve-empty-icon">▷</span><b>从一段视频开始</b></button>
        </div>
        <div class="ve-preview-footer"><span>{{ rendered ? '成片预览包含所有编辑效果' : `播放位置 ${time(cursor)}` }}</span><button v-if="clips.length" class="ve-button" :disabled="busy || !available" @click="exportVideo(true)">生成完整预览</button></div>
      </section>
      <aside class="ve-card ve-settings">
        <div class="ve-tabs" role="tablist" aria-label="编辑工具"><button v-for="t in [['clip','剪辑'],['frame','画面'],['audio','声音'],['text','文字'],['export','导出']]" :key="t[0]" role="tab" :aria-selected="tab === t[0]" :class="{ active: tab === t[0] }" @click="tab = t[0]">{{ t[1] }}</button></div>
        <div class="ve-settings-content">
          <template v-if="tab === 'clip'">
            <h3>裁剪与变速</h3>
            <template v-if="current"><p class="ve-current-name">{{ current.name }}</p><div class="ve-field-row"><label>开始（秒）<input v-model.number="current.start" type="number" min="0" :max="current.end - .1" step="0.01" /></label><label>结束（秒）<input v-model.number="current.end" type="number" :min="current.start + .1" :max="current.duration" step="0.01" /></label></div><div class="ve-field-row"><button class="ve-button" @click="current.start = roundSeconds(Math.min(cursor, current.end - .1))">当前位置设为开始</button><button class="ve-button" @click="current.end = roundSeconds(Math.max(cursor, current.start + .1))">当前位置设为结束</button></div><label class="ve-field">播放速度<select v-model.number="current.speed"><option v-for="n in [.25,.5,.75,1,1.25,1.5,2,3,4]" :key="n" :value="n">{{ n }}×{{ n === 1 ? ' · 正常' : '' }}</option></select></label></template>
          </template>
          <template v-if="tab === 'frame'"><h3>画幅与方向</h3><label class="ve-field">成片比例<select v-model="options.ratio"><option value="source">跟随首个片段</option><option v-for="r in ['16:9','9:16','1:1','4:3','3:4']" :key="r" :value="r">{{ r }}{{ r === '9:16' ? ' · 竖屏' : r === '16:9' ? ' · 横屏' : '' }}</option></select></label><label class="ve-field">画面适配<select v-model="options.fit"><option value="pad">完整显示 · 黑边填充</option><option value="crop">填满画面 · 居中裁切</option></select></label><template v-if="current"><label class="ve-field">当前片段旋转<select v-model.number="current.rotate"><option v-for="n in [0,90,180,270]" :key="n" :value="n">{{ n }}°</option></select></label><label class="ve-check"><input v-model="current.flip" type="checkbox" />水平镜像</label></template></template>
          <template v-if="tab === 'audio'"><h3>原声与配乐</h3><template v-if="current"><label class="ve-field">当前片段原声 · {{ Math.round(current.volume * 100) }}%<input v-model.number="current.volume" type="range" min="0" max="2" step=".05" /></label><button class="ve-button" @click="current.volume = current.volume ? 0 : 1">{{ current.volume ? '静音此片段' : '恢复原声' }}</button></template><hr /><label class="ve-field">背景音乐<select v-model="options.bgm"><option value="">不添加配乐</option><option v-for="a in assets.filter(a => a.audio)" :key="a.id" :value="a.id">{{ a.name }}</option></select></label><button class="ve-button" :disabled="uploading" @click="musicInput.click()">＋ 添加配乐</button><template v-if="music"><audio class="ve-audio" :src="mediaUrl(music.id)" controls /><label class="ve-field">配乐音量 · {{ Math.round(options.musicVolume * 100) }}%<input v-model.number="options.musicVolume" type="range" min="0" max="2" step=".05" /></label></template></template>
          <template v-if="tab === 'text'"><h3>添加文字</h3><article v-for="(t, i) in options.texts" :key="i" class="ve-text-item"><div class="ve-panel-head"><b>文字 {{ i + 1 }}</b><button aria-label="删除文字" @click="options.texts.splice(i, 1)">删除</button></div><label class="ve-field">内容<textarea v-model="t.text" maxlength="300" rows="2" placeholder="输入文字" /></label><div class="ve-field-row"><label>开始（秒）<input v-model.number="t.start" type="number" min="0" :max="total" step=".1" /></label><label>结束（秒）<input v-model.number="t.end" type="number" min="0" :max="total" step=".1" /></label></div><div class="ve-field-row"><label>位置<select v-model="t.position"><option value="top">顶部</option><option value="center">居中</option><option value="bottom">底部</option></select></label><label>字号<input v-model.number="t.size" type="number" min="12" max="96" /></label><label>颜色<input v-model="t.color" type="color" /></label></div></article><button class="ve-button" :disabled="!clips.length || options.texts.length >= 10" @click="addText">＋ 添加文字</button></template>
          <template v-if="tab === 'export'"><h3>导出设置</h3><label class="ve-field">分辨率（短边）<select v-model.number="options.resolution"><option :value="480">480p · 快速分享</option><option :value="720">720p · 高清</option><option :value="1080">1080p · 全高清</option></select></label><label class="ve-field">画质与文件大小<select v-model="options.quality"><option value="high">高画质 · 文件较大</option><option value="standard">标准 · 推荐</option><option value="small">压缩 · 文件较小</option></select></label><div class="ve-summary"><span>格式<b>MP4 · H.264 / AAC</b></span><span>帧率<b>30 fps</b></span><span>总时长<b>{{ time(total) }}</b></span><span>片段<b>{{ clips.length }} 个</b></span></div></template>
        </div>
        <div class="ve-export-bar"><template v-if="job && busy"><div class="ve-progress"><span :style="{ width: `${job.progress}%` }"></span></div><p>{{ job.status === 'queued' ? '等待导出' : '正在导出' }} · {{ job.progress }}% <button @click="cancel">取消</button></p></template><button class="ve-button ve-primary ve-export" :disabled="!clips.length || busy || !available || uploading" @click="exportVideo(false)">{{ busy ? '正在处理…' : '导出视频' }}</button><a v-if="job?.status === 'done'" class="ve-download" :href="`/api/video/assets/${job.result.id}/download`">下载刚刚导出的视频 ↓</a></div>
      </aside>
    </div>
    <!-- Phosphor Icons v2.1.1 Regular, MIT: arrow-left and arrow-right. -->
    <section class="ve-card ve-timeline"><div class="ve-panel-head"><div><h3>片段时间线 <span class="count-pill">{{ clips.length }}</span></h3></div></div><div class="ve-clip-list"><article v-for="(c, i) in clips" :key="c.key" class="ve-clip" :class="{ selected: selected === i }"><button class="ve-clip-select" @click="select(i)"><video :src="mediaUrl(c.id) + '#t=0.1'" preload="metadata" muted /><span><b>{{ i + 1 }}. {{ c.name }}</b><small>{{ time(c.start) }} — {{ time(c.end) }} · {{ c.speed }}×</small></span></button><div class="ve-clip-actions"><button :disabled="i === 0" aria-label="前移片段" @click="move(i,-1)"><svg class="ic" viewBox="0 0 256 256" aria-hidden="true"><path d="M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z" /></svg></button><button :disabled="i === clips.length - 1" aria-label="后移片段" @click="move(i,1)"><svg class="ic" viewBox="0 0 256 256" aria-hidden="true"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" /></svg></button><button aria-label="复制片段" @click="duplicate(i)">复制</button><button aria-label="移除片段" @click="remove(i)">移除</button></div></article><button class="ve-add-clip" :disabled="uploading" @click="fileInput.click()">＋<span>添加片段</span></button><button class="ve-add-clip" :disabled="uploading || clips.length >= 30" title="从素材库选择已入库的视频，无需再次上传" @click="libraryOpen = true">＋<span>从素材库选择</span></button></div></section>
    <section v-if="outputs.length" class="ve-recent"><h3>最近导出</h3><div class="ve-output-row" v-for="a in outputs.slice(0,5)" :key="a.id"><span>{{ a.name }}</span><small>{{ a.width }} × {{ a.height }} · {{ time(a.duration) }}</small><button class="ve-button" @click="rendered = a">预览</button><button class="ve-button" @click="addAsset(a)">继续编辑</button><a class="ve-button" :href="`/api/video/assets/${a.id}/download`">下载</a></div></section>
  </main>
  <LibraryPicker v-if="libraryOpen" kind="video" :multiple="true" :max="Math.max(0, 30 - clips.length)" title="从素材库选择视频" @close="libraryOpen = false" @confirm="onLibraryPick" />
</template>


