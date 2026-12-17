<!-- 「存为 Skill」弹窗：把当前描述与参数打包成可复用的提示词 Skill -->
<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { state, RATIO_LABELS, closeSkillSave, saveSkill } from '../state.js';

const nameEl = ref(null);

watch(
  () => state.skillSave.open,
  (open) => {
    if (open) nextTick(() => nameEl.value?.focus());
  }
);

const styleLabel = computed(() => {
  const found = state.styles.find((s) => s.id === state.style);
  return found?.label || (state.style === 'none' ? '保持原样' : state.style);
});

const promptExcerpt = computed(() => {
  const text = state.prompt.trim().replace(/\s+/g, ' ');
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
});

const baseSkill = computed(() => {
  const skill = state.skills.find((s) => s.id === state.skill);
  return skill && !skill.custom ? skill.label || skill.name : '';
});
</script>

<template>
  <div class="modal" :hidden="!state.skillSave.open">
    <div class="modal-backdrop" @click="closeSkillSave"></div>
    <div class="modal-card skill-modal" role="dialog" aria-modal="true" aria-label="存为 Skill">
      <header class="modal-head">
        <div>
          <h3>存为 Skill</h3>
          <p>把当前描述与参数打包成一套可复用画风，下次在「提示词 Skill」里直接调用</p>
        </div>
        <button type="button" class="icon-btn" aria-label="关闭" @click="closeSkillSave">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </header>

      <div class="modal-body">
        <div class="field">
          <div class="field-head">
            <span class="field-label">Skill 名称<span class="tag">必填</span></span>
            <span class="field-note">{{ state.skillSave.name.length }} / 30</span>
          </div>
          <input
            ref="nameEl"
            v-model="state.skillSave.name"
            type="text"
            name="skillName"
            maxlength="30"
            placeholder="例如：霓虹雨夜人像 / 水彩旅行手账"
            @keydown.enter.prevent="saveSkill"
          />
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">简介<span class="tag">可选</span></span>
            <span class="field-note">{{ state.skillSave.description.length }} / 120</span>
          </div>
          <input
            v-model="state.skillSave.description"
            type="text"
            name="skillDescription"
            maxlength="120"
            placeholder="留空则按风格与描述自动生成"
            @keydown.enter.prevent="saveSkill"
          />
        </div>

        <div class="skill-summary">
          <div class="skill-summary-title">将保存这套配方</div>
          <dl>
            <div>
              <dt>描述</dt>
              <dd>{{ promptExcerpt || '（空）' }}</dd>
            </div>
            <div>
              <dt>画面风格</dt>
              <dd>{{ styleLabel }}</dd>
            </div>
            <div v-if="state.skillStyle.trim()">
              <dt>风格锁定</dt>
              <dd>{{ state.skillStyle.trim() }}</dd>
            </div>
            <div v-if="state.negative.trim()">
              <dt>负向提示词</dt>
              <dd>{{ state.negative.trim() }}</dd>
            </div>
            <div>
              <dt>画幅</dt>
              <dd>{{ RATIO_LABELS[state.ratio] || state.ratio }}</dd>
            </div>
            <div v-if="baseSkill">
              <dt>基于 Skill</dt>
              <dd>{{ baseSkill }}（生成时沿用其提示词结构）</dd>
            </div>
          </dl>
        </div>

        <p class="field-tip">
          保存后写入本机 <code>skills/</code> 目录的 SKILL.md；下次选中这个 Skill 会自动带入以上描述与参数，改描述即可复用同一套画风。仅本机服务可写，不会执行任何脚本。
        </p>
        <p v-if="state.skillSave.error" class="skill-error">{{ state.skillSave.error }}</p>
      </div>

      <footer class="modal-foot">
        <p class="modal-note">保存后可在左侧「提示词 Skill」下拉里直接选择</p>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" :disabled="state.skillSave.saving" @click="closeSkillSave">取消</button>
          <button
            type="button"
            class="primary"
            :disabled="state.skillSave.saving || !state.skillSave.name.trim()"
            @click="saveSkill"
          >
            {{ state.skillSave.saving ? '保存中…' : '保存 Skill' }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>
