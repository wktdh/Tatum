<!-- 左侧参数面板：按当前模式渲染对应表单项，全部读写 state -->
<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import {
  state,
  CHIPS,
  RATIO_SETS,
  RATIO_LABELS,
  SIZE_MIN,
  SIZE_MAX,
  setRatio,
  syncSizeInputs,
  sizeDefaults,
  isSizeLocked,
  sizeNote,
  ratioNote,
  perRefHint,
  countNote,
  refCanToggle,
  seedSupported,
  seedHintText,
  seedTipText,
  durationRange,
  durationPresets,
  videoResolutions,
  isVideoMode,
  strengthFill,
  promptLabel,
  promptPlaceholder,
  addFiles,
  removeRef,
  removeFrame,
  appendPromptText,
  onSizeInput,
  onSizeChange,
  onDurationInput,
  onDurationChange,
  onSeedInput,
  onRatioChange,
  onStyleChange,
  onSkillChange,
  openSkillSave,
  openSkillDelete,
  fillSkillPrompt,
  onPerRefChange,
} from '../state.js';

const promptEl = ref(null);
const refInput = ref(null);
const frameInput = ref(null);
const dragKind = ref('');

const canToggle = computed(() => refCanToggle());
const perRefLocked = computed(() => state.mode === 'image2image' && state.perRef);
const locked = computed(() => isSizeLocked());
const defaults = computed(() => sizeDefaults());
const durPresets = computed(() => durationPresets());
const durRange = computed(() => durationRange());
const resOptions = computed(() => videoResolutions());
const activeSkill = computed(() => state.skills.find((s) => s.id === state.skill) || null);

watch(
  () => state.focusPromptNonce,
  () => {
    nextTick(() => {
      const el = promptEl.value;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }
);

function onChip(text) {
  appendPromptText(text);
}

function onFilePick(kind, e) {
  const input = e.target;
  if (input.files?.length) addFiles(kind, input.files);
  input.value = '';
}

function onDrop(kind, e) {
  dragKind.value = '';
  const files = e.dataTransfer?.files;
  if (files?.length) addFiles(kind, files);
}

function clampSeedInput(e) {
  onSeedInput(e);
}
</script>

<template>
  <form class="form" autocomplete="off" @submit.prevent>
    <!-- 参考图（图生图） -->
    <template v-if="state.mode === 'image2image'">
      <div class="field">
        <div class="field-head">
          <span class="field-label">参考图<span class="tag">最多 {{ state.maxRef }} 张</span></span>
          <span class="field-note">{{ state.refImages.length }} / {{ state.maxRef }}</span>
        </div>
        <div v-if="state.refImages.length" class="upload-list">
          <div v-for="(src, i) in state.refImages" :key="i" class="upload-item">
            <img :src="src" :alt="`参考图 ${i + 1}`" />
            <button type="button" aria-label="移除" @click="removeRef(i)">
              <svg class="ic"><use href="#i-close" /></svg>
            </button>
          </div>
        </div>
        <div
          v-if="state.refImages.length < state.maxRef"
          class="dropzone"
          :class="{ dragover: dragKind === 'ref' }"
          @click="refInput?.click()"
          @dragenter.prevent="dragKind = 'ref'"
          @dragover.prevent="dragKind = 'ref'"
          @dragleave="dragKind = ''"
          @drop.prevent="onDrop('ref', $event)"
        >
          <svg class="ic"><use href="#i-upload" /></svg>
          <strong>上传参考图</strong>
          <small>JPG / PNG / WebP，自动压缩至 1536px</small>
        </div>
        <input ref="refInput" type="file" accept="image/*" multiple hidden @change="onFilePick('ref', $event)" />
      </div>

      <label class="toggle-row" :class="{ 'is-muted': !canToggle }">
        <input
          type="checkbox"
          name="perRef"
          :checked="state.perRef"
          :disabled="!canToggle"
          @change="onPerRefChange"
        />
        <span class="toggle-text">
          <b>逐张处理</b>
          <small>{{ perRefHint() }}</small>
        </span>
      </label>

      <div class="field">
        <div class="field-head">
          <span class="field-label">改写幅度</span>
          <span class="field-note">越大越偏离原图</span>
        </div>
        <div class="slider-row">
          <input
            type="range"
            min="20"
            max="95"
            step="5"
            name="strength"
            :value="Math.round(state.strength * 100)"
            :style="{ '--fill': strengthFill() }"
            @input="state.strength = Number($event.target.value) / 100"
          />
          <span class="slider-value">{{ state.strength.toFixed(2) }}</span>
        </div>
      </div>
    </template>

    <!-- 首帧图（图生视频） -->
    <template v-if="state.mode === 'image2video'">
      <div class="field">
        <div class="field-head">
          <span class="field-label">首帧图<span class="tag">留空则文生视频</span></span>
          <span class="field-note">点击或拖入</span>
        </div>
        <div v-if="state.firstFrame" class="upload-list">
          <div class="upload-item">
            <img :src="state.firstFrame" alt="首帧图" />
            <button type="button" aria-label="移除" @click="removeFrame">
              <svg class="ic"><use href="#i-close" /></svg>
            </button>
          </div>
        </div>
        <div
          v-if="!state.firstFrame"
          class="dropzone"
          :class="{ dragover: dragKind === 'frame' }"
          @click="frameInput?.click()"
          @dragenter.prevent="dragKind = 'frame'"
          @dragover.prevent="dragKind = 'frame'"
          @dragleave="dragKind = ''"
          @drop.prevent="onDrop('frame', $event)"
        >
          <svg class="ic"><use href="#i-image" /></svg>
          <strong>上传首帧图</strong>
          <small>视频将从这张图开始运动</small>
        </div>
        <input ref="frameInput" type="file" accept="image/*" hidden @change="onFilePick('frame', $event)" />
      </div>
    </template>

    <!-- 描述 -->
    <div class="field">
      <div class="field-head">
        <span class="field-label">
          {{ promptLabel() }}<span class="tag">{{ state.mode === 'image2video' ? '可选' : '必填' }}</span>
        </span>
        <span class="field-note">{{ state.prompt.length }} / 2000</span>
      </div>
      <textarea
        ref="promptEl"
        v-model="state.prompt"
        class="prompt"
        name="prompt"
        maxlength="2000"
        :placeholder="promptPlaceholder()"
      ></textarea>
      <div class="chips">
        <button v-for="c in CHIPS[state.mode]" :key="c" type="button" class="chip" @click="onChip(c)">
          {{ c }}
        </button>
      </div>
      <span v-if="state.mode === 'image2image' && state.perRef" class="field-tip">
        逐张处理：每张参考图单独生成 1 张图。描述请按「单张图」来写（如“更换这个头像的造型”），不要写「3男3女」「共 6 张」这类整套描述；想让脸型、发型、胡须和服装全部重新设计，请明确写“把这张图当作全新角色重新设计，不要保留原图的脸型和发型”；想保留原有服装与配色则直接写明“保留原图服装与配色”。系统会自动追加单张出图与按描述改款的约束。
      </span>
    </div>

    <!-- 负向提示词与画面风格（非视频模式） -->
    <template v-if="!isVideoMode()">
      <div class="field">
        <div class="field-head">
          <span class="field-label">负向提示词<span class="tag">不想出现</span></span>
        </div>
        <textarea
          v-model="state.negative"
          class="negative"
          name="negative"
          maxlength="1000"
          placeholder="例如：文字、水印、变形的手指、过度锐化"
        ></textarea>
      </div>

      <div class="field">
        <div class="field-head">
          <span class="field-label">画面风格</span>
          <span class="field-note">追加到提示词，不覆盖你的描述</span>
        </div>
        <div class="select-wrap">
          <select name="style" aria-label="画面风格" :value="state.style" @change="onStyleChange($event.target.value)">
            <option v-for="s in state.styles" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
          <svg class="ic"><use href="#i-chevron" /></svg>
        </div>
      </div>

      <div class="field">
        <div class="field-head">
          <span class="field-label">提示词 Skill</span>
          <span class="field-actions">
            <button
              v-if="activeSkill && activeSkill.custom"
              type="button"
              class="field-action field-action-danger"
              title="删除当前选中的自定义 Skill（会移除 skills/ 下对应目录，无法恢复）"
              @click="openSkillDelete"
            >
              <svg class="ic"><use href="#i-trash" /></svg><span>删除 Skill</span>
            </button>
            <button
              type="button"
              class="field-action"
              title="把当前描述、风格、风格锁定与负向词保存成可复用的 Skill，并给它取名"
              @click="openSkillSave"
            >
              <svg class="ic"><use href="#i-spark" /></svg><span>存为 Skill</span>
            </button>
          </span>
        </div>
        <div class="select-wrap">
          <select name="skill" aria-label="提示词 Skill" :value="state.skill" @change="onSkillChange($event.target.value)">
            <option value="">不使用</option>
            <option v-for="s in state.skills" :key="s.id" :value="s.id">{{ s.label || s.name }}</option>
          </select>
          <svg class="ic"><use href="#i-chevron" /></svg>
        </div>
        <span v-if="!activeSkill" class="field-tip">选中已保存的 Skill 可整套复用画风；也可把当前描述与参数「存为 Skill」留给下次使用</span>
        <template v-if="activeSkill">
          <input
            v-model="state.skillStyle"
            type="text"
            name="skillStyle"
            maxlength="500"
            placeholder="风格锁定：固定光线、色彩、质感（例如 warm editorial lighting, muted teal palette, 35mm film grain）"
            aria-label="风格锁定"
          />
          <span class="field-tip">
            {{ activeSkill.hint || '选中后按 Skill 的提示词结构组装；同一段风格锁定会用于每一张图' }}
            <template v-if="activeSkill.custom && activeSkill.preset?.prompt">
              · <button type="button" class="inline-link" @click="fillSkillPrompt">填入保存的描述</button>
            </template>
            <template v-if="activeSkill.source"> · <a class="link" :href="activeSkill.source" target="_blank" rel="noreferrer">来源</a></template>
          </span>
        </template>
      </div>
    </template>

    <!-- 画幅比例 -->
    <div class="field">
      <div class="field-head">
        <span class="field-label">画幅比例</span>
        <span class="field-note">{{ ratioNote() }}</span>
      </div>
      <div class="select-wrap">
        <select name="ratio" aria-label="画幅比例" :value="state.ratio" @change="onRatioChange($event.target.value)">
          <option v-for="r in RATIO_SETS[state.mode]" :key="r" :value="r">{{ RATIO_LABELS[r] || r }}</option>
        </select>
        <svg class="ic"><use href="#i-chevron" /></svg>
      </div>
    </div>

    <!-- 尺寸（非视频模式） -->
    <div v-if="!isVideoMode()" class="field">
      <div class="field-head">
        <span class="field-label">尺寸<span class="tag">像素</span></span>
        <span class="field-note">{{ sizeNote() }}</span>
      </div>
      <div class="size-row">
        <label class="size-input">
          <span>宽</span>
          <input
            type="number"
            inputmode="numeric"
            name="width"
            :min="SIZE_MIN"
            :max="SIZE_MAX"
            step="1"
            :value="state.sizeInput.width"
            :placeholder="String(defaults[0])"
            :disabled="locked"
            aria-label="宽度（像素）"
            @input="onSizeInput('width', $event)"
            @change="onSizeChange('width', $event)"
          />
          <span>px</span>
        </label>
        <span class="size-x">×</span>
        <label class="size-input">
          <span>高</span>
          <input
            type="number"
            inputmode="numeric"
            name="height"
            :min="SIZE_MIN"
            :max="SIZE_MAX"
            step="1"
            :value="state.sizeInput.height"
            :placeholder="String(defaults[1])"
            :disabled="locked"
            aria-label="高度（像素）"
            @input="onSizeInput('height', $event)"
            @change="onSizeChange('height', $event)"
          />
          <span>px</span>
        </label>
      </div>
    </div>

    <!-- 图片参数：生成数量 / 随机种子 -->
    <template v-if="!isVideoMode()">
      <div class="field">
        <div class="field-head">
          <span class="field-label">生成数量</span>
          <span class="field-note">{{ countNote() }}</span>
        </div>
        <div class="select-wrap">
          <select
            name="count"
            aria-label="生成数量"
            :value="state.count"
            :disabled="perRefLocked"
            @change="state.count = Number($event.target.value)"
          >
            <option v-for="n in 10" :key="n" :value="n">{{ n }} 张</option>
          </select>
          <svg class="ic"><use href="#i-chevron" /></svg>
        </div>
      </div>

      <div class="field">
        <div class="field-head">
          <span class="field-label">
            随机种子
            <span class="seed-help" tabindex="0" aria-label="随机种子用途说明" aria-describedby="seedTip">
              <svg class="ic"><use href="#i-question" /></svg>
              <span class="help-bubble" id="seedTip" role="tooltip">{{ seedTipText() }}</span>
            </span>
          </span>
          <span class="field-note">{{ seedHintText() }}</span>
        </div>
        <input
          type="text"
          inputmode="numeric"
          name="seed"
          maxlength="10"
          placeholder="留空则随机生成并记录"
          :value="state.seed"
          @input="clampSeedInput"
        />
      </div>
    </template>

    <!-- 视频参数：时长 / 分辨率 -->
    <template v-else>
      <div class="field">
        <div class="field-head">
          <span class="field-label">视频时长</span>
          <span class="field-note">{{ durRange.min }}–{{ durRange.max }} 秒 · 整数</span>
        </div>
        <div class="duration-row">
          <div v-if="durPresets.length" class="seg">
            <button
              v-for="d in durPresets"
              :key="d.value"
              type="button"
              :class="{ active: state.duration === d.value }"
              :disabled="d.disabled"
              :title="d.disabled ? `当前模型最长 ${durRange.max} 秒，无法选择 ${d.value} 秒` : ''"
              @click="state.duration = d.value"
            >
              {{ d.value }} 秒
            </button>
          </div>
          <label class="size-input duration-input">
            <input
              type="number"
              inputmode="numeric"
              name="duration"
              :min="durRange.min"
              :max="durRange.max"
              step="1"
              :value="state.duration"
              aria-label="自定义时长（秒）"
              @input="onDurationInput"
              @change="onDurationChange"
            />
            <span>秒</span>
          </label>
        </div>
      </div>

      <div class="field">
        <div class="field-head"><span class="field-label">分辨率</span></div>
        <div class="seg">
          <button
            v-for="r in resOptions"
            :key="r"
            type="button"
            :class="{ active: state.resolution === r }"
            @click="state.resolution = r"
          >
            {{ r === '4k' ? '4K' : r }}
          </button>
        </div>
      </div>
    </template>
  </form>
</template>
