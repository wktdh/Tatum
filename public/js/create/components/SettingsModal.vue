<!-- 设置弹窗：图片模型 / 视频模型配置与作品保存位置 -->
<script setup>
import { nextTick, reactive } from 'vue';
import {
  state,
  openSettings,
  closeSettings,
  applySettings,
  clearProviderKey,
  chooseSaveFolder,
  resetSaveFolder,
} from '../state.js';
import * as saver from '../../saver.js';

const PANES = [
  {
    mode: 'image',
    label: '图片模型',
    note: '文生图 / 图生图使用 · OpenAI',
    modelTitle: '图像模型',
    modelNote: '从列表选择，也可自定义模型 ID',
  },
  {
    mode: 'video',
    label: '视频模型',
    note: '文生视频 / 图生视频使用 · 火山方舟 Seedance',
    modelTitle: '视频模型',
    modelNote: '从列表选择 Seedance 模型，也可自定义 ID',
  },
];

const supported = saver.isSupported();
const customInputs = reactive({});

function selectTab(mode) {
  state.settings.tab = mode;
}

function onModelSelect(mode) {
  const form = state.settings.form[mode];
  if (form.model === '__custom__') {
    nextTick(() => customInputs[mode]?.focus());
  }
}

function pickDir() {
  chooseSaveFolder();
}
</script>

<template>
  <div class="modal" :hidden="!state.settings.open">
    <div class="modal-backdrop" @click="closeSettings"></div>
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="设置">
      <header class="modal-head">
        <div>
          <h3>设置</h3>
          <p>模型服务与作品保存位置</p>
        </div>
        <button class="icon-btn" aria-label="关闭" @click="closeSettings">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </header>

      <div class="modal-body">
        <p v-if="state.settings.loading" class="settings-loading">正在读取配置…</p>

        <div v-else-if="state.settings.error" class="settings-error">
          <p class="settings-error-title">
            {{ state.settings.error.stale ? '本地服务还是旧版本，缺少模型配置接口' : '读取配置失败' }}
          </p>
          <template v-if="state.settings.error.stale">
            <p class="settings-error-body">
              前端已经更新，但正在运行的 Node 服务是改动前启动的。在运行服务的终端里按 <kbd>Ctrl</kbd> + <kbd>C</kbd>
              停掉，重新启动后再点下方「重新读取」，密钥与模型配置不需要重新填写。
            </p>
          </template>
          <p v-else class="settings-error-body">{{ state.settings.error.message }}</p>
          <button type="button" class="ghost-btn" @click="openSettings">重新读取</button>
        </div>

        <template v-else-if="state.settings.data">
          <section class="settings-section settings-models">
            <div class="seg settings-tabs" role="tablist" aria-label="模型配置">
              <button
                v-for="pane in PANES"
                :key="pane.mode"
                type="button"
                role="tab"
                :aria-selected="state.settings.tab === pane.mode"
                :aria-controls="`model-pane-${pane.mode}`"
                :class="{ active: state.settings.tab === pane.mode }"
                @click="selectTab(pane.mode)"
              >
                {{ pane.label }}
              </button>
            </div>

            <div
              v-for="pane in PANES"
              :id="`model-pane-${pane.mode}`"
              :key="pane.mode"
              class="model-pane"
              role="tabpanel"
              :hidden="state.settings.tab !== pane.mode"
            >
              <p class="model-pane-note">{{ pane.note }}</p>
              <div class="settings-panel">
                <div class="field">
                  <div class="field-head">
                    <span class="field-label">API Key</span>
                    <span v-if="state.settings.form[pane.mode].configured" class="settings-hint ok">
                      <span class="dot"></span>已配置 {{ state.settings.form[pane.mode].hint }}
                    </span>
                    <span v-else class="settings-hint"><span class="dot"></span>未配置</span>
                  </div>
                  <div class="key-row">
                    <input
                      v-model="state.settings.form[pane.mode].apiKey"
                      type="password"
                      autocomplete="off"
                      :placeholder="state.settings.form[pane.mode].configured ? '已保存，留空则不修改' : '粘贴 API Key'"
                    />
                    <button
                      v-if="state.settings.form[pane.mode].configured"
                      type="button"
                      class="ghost-btn"
                      @click="clearProviderKey(state.settings.form[pane.mode].pid)"
                    >
                      清除
                    </button>
                  </div>
                </div>

                <div class="field">
                  <div class="field-head">
                    <span class="field-label">接口地址</span>
                    <span class="field-note">留空使用默认</span>
                  </div>
                  <input
                    v-model="state.settings.form[pane.mode].baseUrl"
                    type="text"
                    :placeholder="state.settings.form[pane.mode].defaultBaseUrl"
                  />
                  <p v-if="pane.mode === 'video'" class="base-url-tip">
                    火山方舟官方地址以 /api/v3 结尾；使用中转站时同样要填其方舟兼容地址（如
                    https://ai.julingcloud.cn/api/v3），不要填成图片用的 /v1。
                  </p>
                </div>

                <div class="field">
                  <div class="field-head">
                    <span class="field-label">{{ pane.modelTitle }}</span>
                    <span class="field-note">{{ pane.modelNote }}</span>
                  </div>
                  <div class="select-wrap">
                    <select
                      v-model="state.settings.form[pane.mode].model"
                      :aria-label="pane.modelTitle"
                      @change="onModelSelect(pane.mode)"
                    >
                      <option
                        v-for="opt in state.settings.form[pane.mode].options"
                        :key="opt.id"
                        :value="opt.id"
                      >
                        {{ opt.label }}{{ opt.label.includes(opt.id) ? '' : `（${opt.id}）` }}
                      </option>
                      <option value="__custom__">自定义模型 ID…</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                  <input
                    v-if="state.settings.form[pane.mode].model === '__custom__'"
                    :ref="(el) => (customInputs[pane.mode] = el)"
                    v-model="state.settings.form[pane.mode].customModel"
                    type="text"
                    class="model-custom"
                    placeholder="输入控制台里的模型 ID"
                  />
                </div>
              </div>
            </div>
          </section>

          <p class="settings-note">
            用上方标签切换图片与视频模型配置；模型 ID 以服务商控制台里「已开通」的实际值为准，不确定时先保持候选默认值。
          </p>

          <div class="settings-panel save-loc-panel">
            <div class="field">
              <div class="field-head">
                <span class="field-label">作品保存位置</span>
                <span class="field-note">保存在本机服务，点选即生效</span>
              </div>
              <div class="save-loc-row">
                <span class="save-loc-path" :class="{ 'is-custom': Boolean(state.saveDirName) }">
                  {{ state.saveDirName ? state.saveDirPath || state.saveDirName : '浏览器默认下载目录' }}
                </span>
                <button
                  type="button"
                  class="ghost-btn"
                  :disabled="!supported"
                  :title="state.settings.picking ? '点击可取消当前选择框并重新打开' : ''"
                  @click="pickDir"
                >
                  {{ state.settings.picking ? '等待选择…（点此重开）' : state.saveDirName ? '更换文件夹' : '选择文件夹' }}
                </button>
                <button
                  v-if="state.saveDirName"
                  type="button"
                  class="link-btn"
                  @click="resetSaveFolder"
                >
                  恢复默认
                </button>
              </div>
              <p class="settings-note">
                {{
                  supported
                    ? '默认保存到浏览器的下载目录。指定文件夹后，新生成的作品会自动写入该文件夹（点「下载」也会直接写入），不再弹出保存框，也没有浏览器授权确认弹窗；同名文件自动追加序号，不会覆盖。保存位置记录在本机 Tatum 服务中，刷新或重启后仍然有效。'
                    : '当前环境无法指定文件夹，暂时只能保存到浏览器下载目录。'
                }}
              </p>
            </div>
          </div>
        </template>
      </div>

      <footer class="modal-foot">
        <div class="modal-actions">
          <button type="button" class="ghost-btn" @click="closeSettings">取消</button>
          <button
            type="button"
            class="primary"
            :disabled="state.settings.loading || Boolean(state.settings.error) || state.settings.saving"
            @click="applySettings"
          >
            {{ state.settings.saving ? '保存中…' : '保存并应用' }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>
