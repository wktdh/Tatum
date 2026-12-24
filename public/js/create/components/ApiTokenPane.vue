<!-- 设置弹窗「对外 API」标签页：管理 /api/v1 访问 Token（仅本机页面可管理，明文只在创建时显示一次） -->
<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { state } from '../state.js';
import { createApiToken, fetchApiTokens, revokeApiToken } from '../../api.js';

const tokens = ref([]);
const scopes = ref([]);
const limits = ref({});
const loading = ref(false);
const loadError = ref('');
const creating = ref(false);
const createError = ref('');
const name = ref('');
const selected = ref([]);
const created = ref(null); // { token, item }
const copied = ref(false);
const notice = ref('');
const actionError = ref('');
const pendingRevoke = ref('');
const revoking = ref(false);

const apiBase = computed(() => `${window.location.origin}/api/v1`);
const canCreate = computed(() => Boolean(name.value.trim()) && selected.value.length > 0 && !creating.value);
const scopeLabels = computed(() => Object.fromEntries(scopes.value.map((s) => [s.id, s.label])));

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function load() {
  loading.value = true;
  loadError.value = '';
  try {
    const data = await fetchApiTokens();
    tokens.value = Array.isArray(data.tokens) ? data.tokens : [];
    scopes.value = Array.isArray(data.scopes) ? data.scopes : [];
    limits.value = data.limits || {};
    if (!selected.value.length && scopes.value.length) {
      selected.value = scopes.value.filter((s) => s.id !== 'library:write').map((s) => s.id);
    }
  } catch (err) {
    loadError.value = err?.message || '读取 Token 列表失败';
  } finally {
    loading.value = false;
  }
}

async function submitCreate() {
  if (!canCreate.value) return;
  creating.value = true;
  createError.value = '';
  notice.value = '';
  try {
    const data = await createApiToken({ name: name.value.trim(), scopes: selected.value });
    created.value = { token: data.token, item: data.item };
    copied.value = false;
    name.value = '';
    notice.value = `已创建 Token「${data.item?.name || ''}」，请立即复制保存明文，关闭弹窗后无法再次查看。`;
    await load();
  } catch (err) {
    createError.value = err?.message || '创建 Token 失败';
  } finally {
    creating.value = false;
  }
}

async function copyCreated() {
  if (!created.value?.token) return;
  const text = created.value.token;
  actionError.value = '';
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise((_, reject) => setTimeout(() => reject(new Error('clipboard timeout')), 800)),
      ]);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    // 部分浏览器/无头环境拒绝异步剪贴板权限，退回选中输入框 + execCommand 复制
    try {
      const input = document.querySelector('.apitoken-raw-input');
      if (input) {
        input.focus();
        input.select();
        ok = document.execCommand('copy');
      }
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    actionError.value = '复制失败，请手动选中 Token 复制';
    return;
  }
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 1800);
}

async function confirmRevoke(id) {
  if (revoking.value) return;
  revoking.value = true;
  actionError.value = '';
  notice.value = '';
  try {
    await revokeApiToken(id);
    const target = tokens.value.find((t) => t.id === id);
    tokens.value = tokens.value.filter((t) => t.id !== id);
    pendingRevoke.value = '';
    notice.value = `已撤销 Token${target ? `「${target.name}」` : ''}，使用它的请求会立即返回 401。`;
  } catch (err) {
    actionError.value = err?.message || '撤销 Token 失败';
  } finally {
    revoking.value = false;
  }
}

watch(
  () => state.settings.open,
  (open) => {
    if (open) {
      notice.value = '';
      actionError.value = '';
      pendingRevoke.value = '';
      load();
    }
  }
);
onMounted(load);
</script>

<template>
  <section class="settings-section settings-api">
    <div class="apitoken-intro">
      <p class="apitoken-desc">
        供脚本、本机服务或其他系统通过 HTTP 调用图片 / 视频生成与素材库接口。接口地址为
        <code>{{ apiBase }}</code>，请求头携带 <code>Authorization: Bearer &lt;Token&gt;</code>。
        生成接口为异步任务：提交后轮询任务状态并下载结果；Token 明文只在创建时显示一次，服务端仅保存哈希。
      </p>
      <p v-if="limits.maxActivePerToken" class="field-note">
        当前限制：每个 Token 同时最多 {{ limits.maxActivePerToken }} 个进行中任务，每天最多
        {{ limits.dailyPerToken }} 个任务；任务结果保留 {{ limits.taskTtlDays }} 天。
      </p>
    </div>

    <p v-if="loadError" class="apitoken-alert is-error" role="alert">{{ loadError }}</p>
    <p v-else-if="actionError" class="apitoken-alert is-error" role="alert">{{ actionError }}</p>
    <p v-else-if="notice" class="apitoken-alert is-ok" role="status">{{ notice }}</p>

    <div v-if="created" class="apitoken-created">
      <div class="apitoken-created-head">
        <b>新 Token 已生成：{{ created.item?.name }}</b>
        <button type="button" class="primary apitoken-copy" @click="copyCreated">
          {{ copied ? '已复制' : '复制 Token' }}
        </button>
      </div>
      <input class="apitoken-raw-input" type="text" readonly :value="created.token" aria-label="新生成的 API Token" @focus="$event.target.select()" />
      <p class="field-note">请复制保存；关闭设置弹窗后将无法再次查看完整 Token。</p>
    </div>

    <div class="settings-panel apitoken-create">
      <div class="field">
        <div class="field-head">
          <label class="field-label" for="apitoken-name">新建 Token</label>
          <span class="field-note">用于区分调用方，例如「ERP 同步」或「本地脚本」</span>
        </div>
        <div class="apitoken-row">
          <input
            id="apitoken-name"
            v-model="name"
            type="text"
            maxlength="40"
            autocomplete="off"
            placeholder="Token 名称（必填，最多 40 字）"
            @keydown.enter.prevent="submitCreate"
          />
          <button type="button" class="primary" :disabled="!canCreate" @click="submitCreate">
            {{ creating ? '生成中…' : '生成 Token' }}
          </button>
        </div>
      </div>
      <div class="field">
        <div class="field-head">
          <span class="field-label">权限范围</span>
          <span class="field-note">按调用需要用最小权限</span>
        </div>
        <div class="apitoken-scopes">
          <label v-for="scope in scopes" :key="scope.id" class="apitoken-scope">
            <input v-model="selected" type="checkbox" :value="scope.id" />
            <span>{{ scope.label }}</span>
            <code>{{ scope.id }}</code>
          </label>
        </div>
      </div>
      <p v-if="createError" class="apitoken-alert is-error" role="alert">{{ createError }}</p>
    </div>

    <div class="apitoken-list-head">
      <span class="field-label">已有 Token</span>
      <span class="field-note">共 {{ tokens.length }} 个</span>
    </div>
    <p v-if="loading && !tokens.length" class="field-note apitoken-loading">正在读取 Token…</p>
    <p v-else-if="!tokens.length" class="field-note apitoken-loading">还没有 Token，填写名称并选择权限后生成第一个。</p>
    <ul v-else class="apitoken-list">
      <li v-for="token in tokens" :key="token.id" class="apitoken-item">
        <div class="apitoken-item-main">
          <b :title="token.name">{{ token.name }}</b>
          <code>{{ token.prefix }}…</code>
          <span class="apitoken-item-meta">创建于 {{ formatTime(token.createdAt) }} · 最近使用 {{ token.lastUsedAt ? formatTime(token.lastUsedAt) : '从未使用' }}</span>
          <div class="apitoken-item-scopes">
            <span v-for="scope in token.scopes" :key="scope" class="apitoken-tag">{{ scopeLabels[scope] || scope }}</span>
          </div>
        </div>
        <div class="apitoken-item-actions">
          <template v-if="pendingRevoke === token.id">
            <button type="button" class="ghost-btn apitoken-danger" :disabled="revoking" @click="confirmRevoke(token.id)">
              {{ revoking ? '撤销中…' : '确认撤销' }}
            </button>
            <button type="button" class="ghost-btn" :disabled="revoking" @click="pendingRevoke = ''">取消</button>
          </template>
          <button v-else type="button" class="ghost-btn" @click="pendingRevoke = token.id">撤销</button>
        </div>
      </li>
    </ul>
  </section>
</template>
