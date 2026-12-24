<!-- 设置弹窗：图片模型 / 视频模型配置与作品保存位置 -->
<script setup>
import { computed, watch } from 'vue';
import { videoResolutionsForModel, normalizeVideoResolution } from '../../video-models.js';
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
import ApiTokenPane from './ApiTokenPane.vue';

const PANES = [
  {
    mode: 'image',
    label: '图片模型',
    note: '文生图 / 图生图使用，兼容 OpenAI 图像 API 的服务商',
    modelTitle: '图像模型 ID',
    modelNote: '从服务商控制台复制模型 ID',
    baseUrlPlaceholder: '兼容 /v1/images/generations 与 /v1/images/edits 的地址',
    baseUrlNote: '填写兼容 OpenAI 的图片接口地址，例如 https://api.openai.com/v1。',
  },
  {
    mode: 'video',
    label: '视频模型',
    note: '文生视频 / 图生视频使用，兼容火山方舟视频 API 的服务商',
    modelTitle: '视频模型 ID',
    modelNote: '从服务商控制台复制模型 ID',
    baseUrlPlaceholder: '兼容 /api/v3/contents/generations 的地址',
    baseUrlNote: '填写兼容火山方舟视频 API 的地址，通常以 /api/v3 结尾。',
  },
];

const videoQualityOptions = computed(() => videoResolutionsForModel(state.settings.form.video.model));
watch(() => state.settings.form.video.model, model => {
  state.settings.form.video.resolution = normalizeVideoResolution(state.settings.form.video.resolution, model);
});

const supported = saver.isSupported();
function selectTab(mode) {
  state.settings.tab = mode;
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
          <p>模型服务、保存位置与对外 API</p>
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
              <button
                type="button"
                role="tab"
                :aria-selected="state.settings.tab === 'api'"
                aria-controls="apitoken-pane"
                :class="{ active: state.settings.tab === 'api' }"
                @click="selectTab('api')"
              >
                对外 API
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
                    <span class="field-label">兼容接口地址</span>
                    <span class="field-note">使用服务商提供的接口前缀</span>
                  </div>
                  <input
                    v-model="state.settings.form[pane.mode].baseUrl"
                    type="text"
                    :placeholder="pane.baseUrlPlaceholder"
                  />
                  <p class="base-url-tip">{{ pane.baseUrlNote }}</p>
                </div>

                <div class="field">
                  <div class="field-head">
                    <span class="field-label">{{ pane.modelTitle }}</span>
                    <span class="field-note">{{ pane.modelNote }}</span>
                  </div>
                  <input
                    v-model="state.settings.form[pane.mode].model"
                    type="text"
                    class="model-custom"
                    placeholder="从服务商控制台复制模型 ID"
                  />
                </div>

                <div v-if="pane.mode === 'image'" class="field">
                  <div class="field-head">
                    <label class="field-label" for="image-quality">图片质量</label>
                  </div>
                  <div class="select-wrap">
                    <select id="image-quality" v-model="state.settings.form.image.quality">
                      <option value="auto">自动</option>
                      <option value="low">低</option>
                      <option value="medium">中</option>
                      <option value="high">高</option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
                <div v-else class="field">
                  <div class="field-head">
                    <label class="field-label" for="video-quality">视频质量（分辨率）</label>
                  </div>
                  <div class="select-wrap">
                    <select id="video-quality" v-model="state.settings.form.video.resolution">
                      <option v-for="resolution in videoQualityOptions" :key="resolution" :value="resolution">
                        {{ resolution.toUpperCase() }}
                      </option>
                    </select>
                    <svg class="ic"><use href="#i-chevron" /></svg>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section v-if="state.settings.tab === 'api'" id="apitoken-pane" class="settings-section" role="tabpanel">
            <ApiTokenPane />
          </section>

          <p v-if="state.settings.tab !== 'api'" class="settings-note">
            图片接口兼容 OpenAI 图像 API；视频接口兼容火山方舟视频 API。可填写支持对应接口格式的服务商提供的地址、API Key 和模型 ID；应用不会预填模型。
          </p>

          <div v-if="state.settings.tab !== 'api'" class="settings-panel save-loc-panel">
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
          <template v-if="state.settings.tab === 'api'">
            <button type="button" class="primary" @click="closeSettings">关闭</button>
          </template>
          <template v-else>
            <button type="button" class="ghost-btn" @click="closeSettings">取消</button>
            <button
              type="button"
              class="primary"
              :disabled="state.settings.loading || Boolean(state.settings.error) || state.settings.saving"
              @click="applySettings"
            >
              {{ state.settings.saving ? '保存中…' : '保存并应用' }}
            </button>
          </template>
        </div>
      </footer>
    </div>
  </div>
</template>
