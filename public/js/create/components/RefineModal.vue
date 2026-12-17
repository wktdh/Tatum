<!-- 「继续修改这张图」弹窗 -->
<script setup>
import { nextTick, ref, watch } from 'vue';
import {
  state,
  REFINE_CHIPS,
  closeRefine,
  appendRefineText,
  runRefine,
  refineOriginLabel,
  refineStrengthFill,
  shortText,
} from '../state.js';

const promptEl = ref(null);

function focusPrompt() {
  nextTick(() => {
    const el = promptEl.value;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}

watch(
  () => state.refine.open,
  (open) => {
    if (open) focusPrompt();
  }
);

watch(
  () => state.refine._focus,
  () => focusPrompt()
);
</script>

<template>
  <div class="modal refine-modal" :hidden="!state.refine.open">
    <div class="modal-backdrop" @click="closeRefine"></div>
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="继续修改这张图">
      <header class="modal-head">
        <div>
          <h3>继续修改这张图</h3>
          <p>以这张图为底图，只描述想改的地方；左侧面板的画面描述不会带进来</p>
        </div>
        <button class="icon-btn" aria-label="关闭" @click="closeRefine">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </header>

      <div v-if="state.refine.base" class="modal-body">
        <div class="refine-base">
          <img :src="state.refine.base.dataUrl" alt="底图" />
          <div class="refine-base-info">
            <b>底图</b>
            <span>
              {{ state.refine.base.originalWidth }} × {{ state.refine.base.originalHeight }} · 来源：{{
                refineOriginLabel(state.refine.base.item)
              }}
            </span>
            <small :title="state.refine.base.item.prompt || ''">
              {{ shortText(state.refine.base.item.prompt) || '无描述' }}
            </small>
          </div>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">修改描述<span class="tag">必填</span></span>
            <span class="field-note">{{ state.refine.prompt.length }} / 2000</span>
          </div>
          <textarea
            ref="promptEl"
            v-model="state.refine.prompt"
            class="prompt"
            maxlength="2000"
            placeholder="只写要改的那一处，例如：把右上角的文字改成「Tatum」，其余保持不变"
          ></textarea>
          <div class="chips">
            <button
              v-for="c in REFINE_CHIPS"
              :key="c"
              type="button"
              class="chip"
              @click="appendRefineText(c)"
            >
              {{ c }}
            </button>
          </div>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">改写幅度</span>
            <span class="field-note">越小越贴近底图</span>
          </div>
          <div class="slider-row">
            <input
              type="range"
              min="10"
              max="90"
              step="5"
              :value="Math.round(state.refine.strength * 100)"
              :style="{ '--fill': refineStrengthFill() }"
              @input="state.refine.strength = Number($event.target.value) / 100"
            />
            <span class="slider-value">{{ state.refine.strength.toFixed(2) }}</span>
          </div>
        </div>

        <div class="field">
          <div class="field-head">
            <span class="field-label">输出数量</span>
            <span class="field-note">单次最多 10 张</span>
          </div>
          <div class="select-wrap">
            <select
              name="refineCount"
              aria-label="输出数量"
              :value="state.refine.count"
              @change="state.refine.count = Number($event.target.value)"
            >
              <option v-for="n in 10" :key="n" :value="n">{{ n }} 张</option>
            </select>
            <svg class="ic"><use href="#i-chevron" /></svg>
          </div>
        </div>
      </div>

      <footer class="modal-foot">
        <p class="modal-note">保持底图尺寸与构图；没有提到的部分会尽量保持不变</p>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" @click="closeRefine">取消</button>
          <button type="button" class="primary" @click="runRefine">开始修改</button>
        </div>
      </footer>
    </div>
  </div>
</template>
