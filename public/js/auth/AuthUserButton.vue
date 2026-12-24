<script setup>
import { authState, logout } from '../auth.js';
import { ref } from 'vue';
const busy = ref(false);
async function signOut() {
  if (busy.value) return;
  busy.value = true;
  try { await logout(); location.reload(); } finally { busy.value = false; }
}
</script>
<template>
  <div v-if="authState.user" class="auth-user-chip" :title="authState.user.role === 'admin' ? '管理员账号' : '普通账号'">
    <span class="auth-user-name">{{ authState.user.username }}</span>
    <button type="button" class="auth-logout" :disabled="busy" @click="signOut">{{ busy ? '退出中…' : '退出' }}</button>
  </div>
</template>
<style>
.auth-user-chip { display:inline-flex; align-items:center; gap:7px; height:32px; padding:0 8px 0 10px; border:1px solid #dfe4ec; border-radius:9px; background:#fff; color:#535b6b; font-size:12px; }
.auth-user-name { max-width:120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
.auth-logout { border:0; border-left:1px solid #e5e8ef; padding:0 0 0 8px; background:none; color:#7b8493; cursor:pointer; font-size:11px; }
.auth-logout:hover { color:#b02a37; }.auth-logout:disabled { opacity:.55; cursor:default; }
</style>
