<!-- 「删除 Skill」确认弹窗：删除当前选中的自定义提示词 Skill（移除 skills/<id>/ 目录） -->
<script setup>
import { computed } from 'vue';
import { state, closeSkillDelete, confirmSkillDelete } from '../state.js';

const target = computed(() => state.skillDelete.target || {});
const skillPath = computed(() => `skills/${target.value.id || ''}/`);
</script>

<template>
  <div class="modal" :hidden="!state.skillDelete.open">
    <div class="modal-backdrop" @click="closeSkillDelete"></div>
    <div class="modal-card skill-modal delete-skill-modal" role="dialog" aria-modal="true" aria-label="删除 Skill">
      <header class="modal-head">
        <div>
          <h3>删除 Skill</h3>
          <p>永久移除这个自定义 Skill，下次生成时不能再选择它</p>
        </div>
        <button type="button" class="icon-btn" aria-label="关闭" @click="closeSkillDelete">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </header>

      <div class="modal-body">
        <div class="skill-summary">
          <div class="skill-summary-title">即将删除</div>
          <dl>
            <div>
              <dt>Skill 名称</dt>
              <dd>{{ target.label || target.id }}</dd>
            </div>
            <div v-if="target.description">
              <dt>简介</dt>
              <dd>{{ target.description }}</dd>
            </div>
            <div>
              <dt>本机目录</dt>
              <dd><code>{{ skillPath }}</code></dd>
            </div>
          </dl>
        </div>

        <p class="skill-delete-warn">
          将从本机 <code>skills/</code> 目录删除上方的整个文件夹（含 SKILL.md），<strong>删除后无法恢复</strong>。已生成的图片与历史记录不受影响；如需再次使用，只能在创作页重新「存为 Skill」。
        </p>
        <p v-if="state.skillDelete.error" class="skill-error">{{ state.skillDelete.error }}</p>
      </div>

      <footer class="modal-foot">
        <p class="modal-note">只能删除自定义 Skill，内置 Skill 不可删除</p>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" :disabled="state.skillDelete.deleting" @click="closeSkillDelete">取消</button>
          <button
            type="button"
            class="primary danger"
            :disabled="state.skillDelete.deleting"
            @click="confirmSkillDelete"
          >
            {{ state.skillDelete.deleting ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>
