<script setup>
import { computed, nextTick, ref } from 'vue';
import logoUrl from '../../tatum-logo.png';
import { authState, login, register, setupAdmin } from '../auth.js';

const mode = ref(authState.requiresSetup ? 'setup' : 'login');
const username = ref('');
const password = ref('');
const confirmPassword = ref('');
const setupCode = ref('');
const showPassword = ref(false);
const busy = ref(false);
const error = ref('');
const success = ref('');
const usernameInput = ref(null);
const points = ['任务按账号独立保存', '素材与下载权限隔离', '管理员与普通用户分权'];

const isSetup = computed(() => mode.value === 'setup');
const isRegister = computed(() => mode.value === 'register');
const title = computed(() => (isSetup.value ? '创建管理员账号' : isRegister.value ? '注册普通账号' : '登录工作台'));
const submitLabel = computed(() => (busy.value ? '正在处理…' : isSetup.value ? '创建管理员并登录' : isRegister.value ? '注册并登录' : '登录'));

function switchMode(next) {
  mode.value = next;
  error.value = '';
  success.value = '';
  password.value = '';
  confirmPassword.value = '';
  setupCode.value = '';
  showPassword.value = false;
  nextTick(() => usernameInput.value?.focus());
}

async function submit() {
  error.value = '';
  success.value = '';
  const name = username.value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(name)) {
    error.value = '用户名需为 3–32 位字母、数字、下划线或连字符';
    return;
  }
  if (password.value.length < 6) {
    error.value = '密码至少 6 个字符';
    return;
  }
  if (isRegister.value && password.value !== confirmPassword.value) {
    error.value = '两次输入的密码不一致';
    return;
  }
  if (isSetup.value && !setupCode.value.trim()) {
    error.value = '请输入本机初始化码';
    return;
  }
  busy.value = true;
  try {
    if (isSetup.value) await setupAdmin(name, password.value, setupCode.value.trim());
    else if (isRegister.value) await register(name, password.value);
    else await login(name, password.value);
    location.reload();
  } catch (err) {
    error.value = err.message || '操作失败，请稍后重试';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="auth-page">
    <section class="auth-shell">
      <aside class="auth-intro">
        <div class="auth-brand"><img :src="logoUrl" alt="Tatum" /><div><b>Tatum</b><span>AI 视觉创作工作台</span></div></div>
        <div class="auth-intro-copy">
          <span class="auth-eyebrow">LOCAL CREATIVE STUDIO</span>
          <h1>把灵感，变成<br /><strong>看得见的作品。</strong></h1>
          <p>登录后即可继续使用文生图、图生图、视频生成与素材库。所有数据保存在本机，不会自动上传到云端。</p>
        </div>
        <!-- Phosphor Icons v2.1.1 Light, MIT: check-circle, eye, eye-slash, arrow-right -->
        <div class="auth-points">
          <span v-for="point in points" :key="point">
            <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76ZM230,128A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z" /></svg>
            {{ point }}
          </span>
        </div>
        <small class="auth-local-note">本地服务 · localhost:5173</small>
      </aside>

      <section class="auth-panel">
        <div class="auth-heading">
          <h2>{{ title }}</h2>
          <p v-if="isSetup">首次启动需要先创建本机管理员。初始化码位于服务端 <code>data/auth-setup-code.txt</code>。</p>
          <p v-else-if="isRegister">注册后将以普通用户身份登录，不能修改模型设置或管理本机配置。</p>
          <p v-else>请输入账号和密码，继续使用你的本地创作空间。</p>
        </div>

        <form class="auth-form" @submit.prevent="submit">
          <label class="auth-field"><span>用户名</span><input ref="usernameInput" v-model="username" autocomplete="username" maxlength="32" placeholder="例如 admin 或 creator" autofocus /></label>
          <label v-if="isSetup" class="auth-field"><span>管理员初始化码</span><input v-model="setupCode" type="password" autocomplete="one-time-code" placeholder="粘贴 data/auth-setup-code.txt 内容" /></label>
          <label class="auth-field"><span>密码</span><span class="auth-password"><input v-model="password" :type="showPassword ? 'text' : 'password'" :autocomplete="isRegister || isSetup ? 'new-password' : 'current-password'" maxlength="256" placeholder="至少 6 个字符" /><button type="button" :aria-label="showPassword ? '隐藏密码' : '显示密码'" :title="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword"><svg v-if="showPassword" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M52.44,36A6,6,0,0,0,43.56,44L64.44,67c-37.28,21.9-53.23,57-53.92,58.57a6,6,0,0,0,0,4.88c.34.77,8.66,19.22,27.24,37.8C55,185.47,84.62,206,128,206a124.91,124.91,0,0,0,52.57-11.25l23,25.29a6,6,0,0,0,8.88-8.08Zm48.62,71.32,45,49.52a34,34,0,0,1-45-49.52ZM128,194c-31.38,0-58.78-11.42-81.45-33.93A134.57,134.57,0,0,1,22.69,128c4.29-8.2,20.1-35.18,50-51.91L92.89,98.3a46,46,0,0,0,61.35,67.48l17.81,19.6A113.47,113.47,0,0,1,128,194Zm6.4-99.4a6,6,0,0,1,2.25-11.79,46.17,46.17,0,0,1,37.15,40.87,6,6,0,0,1-5.42,6.53l-.56,0a6,6,0,0,1-6-5.45A34.1,34.1,0,0,0,134.4,94.6Zm111.08,35.85c-.41.92-10.37,23-32.86,43.12a6,6,0,1,1-8-8.94A134.07,134.07,0,0,0,233.31,128a134.67,134.67,0,0,0-23.86-32.07C186.78,73.42,159.38,62,128,62a120.19,120.19,0,0,0-19.69,1.6,6,6,0,1,1-2-11.83A131.12,131.12,0,0,1,128,50c43.38,0,73,20.54,90.24,37.76,18.58,18.58,26.9,37,27.24,37.81A6,6,0,0,1,245.48,130.45Z" /></svg><svg v-else viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M245.48,125.57c-.34-.78-8.66-19.23-27.24-37.81C201,70.54,171.38,50,128,50S55,70.54,37.76,87.76c-18.58,18.58-26.9,37-27.24,37.81a6,6,0,0,0,0,4.88c.34.77,8.66,19.22,27.24,37.8C55,185.47,84.62,206,128,206s73-20.53,90.24-37.75c18.58-18.58,26.9-37,27.24-37.8A6,6,0,0,0,245.48,125.57ZM128,194c-31.38,0-58.78-11.42-81.45-33.93A134.77,134.77,0,0,1,22.69,128,134.56,134.56,0,0,1,46.55,95.94C69.22,73.42,96.62,62,128,62s58.78,11.42,81.45,33.94A134.56,134.56,0,0,1,233.31,128C226.94,140.21,195,194,128,194Zm0-112a46,46,0,1,0,46,46A46.06,46.06,0,0,0,128,82Zm0,80a34,34,0,1,1,34-34A34,34,0,0,1,128,162Z" /></svg></button></span></label>
          <label v-if="isRegister" class="auth-field"><span>确认密码</span><input v-model="confirmPassword" type="password" autocomplete="new-password" maxlength="256" placeholder="再次输入密码" /></label>
          <p v-if="error" class="auth-message auth-error" role="alert">{{ error }}</p>
          <p v-if="success" class="auth-message auth-success" role="status">{{ success }}</p>
          <button class="auth-submit" type="submit" :disabled="busy"><span>{{ submitLabel }}</span><svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M220.24,132.24l-72,72a6,6,0,0,1-8.48-8.48L201.51,134H40a6,6,0,0,1,0-12H201.51L139.76,60.24a6,6,0,0,1,8.48-8.48l72,72A6,6,0,0,1,220.24,132.24Z" /></svg></button>
        </form>

        <p v-if="authState.error" class="auth-message auth-error">{{ authState.error }}</p>
        <div v-if="!isSetup" class="auth-switch" role="tablist" aria-label="账号操作">
          <button type="button" role="tab" :aria-selected="isRegister" :class="{ active: isRegister }" @click="switchMode('register')">注册</button>
          <button v-if="isRegister" type="button" role="tab" :aria-selected="false" @click="switchMode('login')">直接登录</button>
        </div>
        <p class="auth-footnote">账号数据存储在当前 Tatum 实例的 <code>data/auth.json</code> 中</p>
      </section>
    </section>
  </main>
</template>

<style>
.auth-page { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:28px; box-sizing:border-box; background:#f4f6f1; color:#1f2935; font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
.auth-shell { width:min(940px,100%); min-height:570px; display:grid; grid-template-columns:1fr 1fr; overflow:hidden; border:1px solid #dfe5da; border-radius:24px; background:#fff; box-shadow:0 24px 70px rgba(39,52,36,.13); }
.auth-intro { position:relative; display:flex; flex-direction:column; padding:38px 42px 30px; background:linear-gradient(145deg,#486f29 0%,#35571f 100%); color:#fff; overflow:hidden; }
.auth-intro::after { content:""; position:absolute; width:360px; height:360px; right:-170px; bottom:-160px; border:1px solid rgba(255,255,255,.16); border-radius:50%; box-shadow:0 0 0 42px rgba(255,255,255,.035),0 0 0 84px rgba(255,255,255,.025); }
.auth-brand { position:relative; z-index:1; display:flex; align-items:center; gap:11px; }.auth-brand img { height:42px; padding:6px 2px; box-sizing:content-box; border-radius:16px; background:#fff; box-shadow:0 2px 8px rgba(20,35,10,.08); }.auth-brand div { display:flex; flex-direction:column; gap:3px; }.auth-brand b { font-size:21px; letter-spacing:.02em; }.auth-brand span { color:rgba(255,255,255,.68); font-size:12px; }
.auth-intro-copy { position:relative; z-index:1; margin-top:58px; margin-bottom:28px; }.auth-eyebrow { color:#a9d985; font-size:10px; font-weight:750; letter-spacing:.16em; }.auth-intro-copy h1 { margin:16px 0 18px; font-size:34px; line-height:1.24; letter-spacing:-.04em; font-weight:450; }.auth-intro-copy h1 strong { color:#c9efa7; font-weight:750; }.auth-intro-copy p { max-width:340px; margin:0; color:rgba(255,255,255,.74); font-size:13px; line-height:1.85; }
.auth-points { position:relative; z-index:1; display:flex; flex-direction:column; gap:11px; }.auth-points span { display:flex; align-items:center; gap:8px; color:rgba(255,255,255,.82); font-size:12px; }.auth-points svg { flex:none; width:20px; height:20px; color:#c9efa7; }.auth-local-note { position:relative; z-index:1; margin-top:28px; color:rgba(255,255,255,.45); font-size:11px; }
.auth-panel { display:flex; flex-direction:column; padding:39px 48px 28px; }.auth-eyebrow { color:#a9d985; font-size:10px; font-weight:750; letter-spacing:.16em; }.auth-heading { margin:12px 0 30px; }.auth-heading h2 { margin:0 0 9px; font-size:27px; letter-spacing:-.04em; }.auth-heading p { margin:0; color:#7a8290; font-size:12px; line-height:1.75; }.auth-heading code,.auth-footnote code { color:#4f8f21; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10px; }
.auth-form { display:flex; flex-direction:column; gap:15px; }.auth-field { display:flex; flex-direction:column; gap:7px; color:#505967; font-size:11px; font-weight:700; }.auth-field input { width:100%; height:43px; padding:0 12px; border:1px solid #dce2e8; border-radius:9px; outline:none; background:#fbfcfd; color:#202633; box-sizing:border-box; font:inherit; font-weight:400; transition:border-color .15s,box-shadow .15s,background .15s; }.auth-field input::placeholder { color:#b3bac4; }.auth-field input:focus { border-color:#6aa63d; background:#fff; box-shadow:0 0 0 3px rgba(79,143,33,.11); }.auth-password { position:relative; display:block; }.auth-password input { padding-right:46px; }.auth-password button { position:absolute; right:7px; top:50%; transform:translateY(-50%); display:flex; width:30px; height:30px; align-items:center; justify-content:center; border:0; border-radius:7px; background:none; color:#7c8593; cursor:pointer; transition:color .15s,background .15s; }.auth-password button:hover { color:#4f8f21; background:#f1f6ec; }.auth-password button svg { width:18px; height:18px; }
.auth-submit { display:flex; align-items:center; justify-content:center; gap:12px; height:44px; margin-top:4px; border:0; border-radius:9px; background:#4f8f21; color:#fff; cursor:pointer; font:inherit; font-size:13px; font-weight:700; box-shadow:0 7px 15px rgba(79,143,33,.2); transition:background .15s,transform .15s; }.auth-submit svg { flex:none; width:18px; height:18px; }.auth-submit:hover:not(:disabled) { background:#42771b; transform:translateY(-1px); }.auth-submit:disabled { opacity:.6; cursor:default; }
.auth-switch { display:flex; align-items:center; gap:18px; margin-top:16px; }.auth-switch button { border:0; background:none; padding:0; color:#8a92a0; cursor:pointer; font:inherit; font-size:12px; transition:color .15s; }.auth-switch button:hover { color:#4f8f21; }.auth-switch button.active { color:#4f8f21; font-weight:750; }.auth-message { margin:0; padding:9px 11px; border-radius:8px; font-size:11px; line-height:1.5; }.auth-error { color:#ad2738; background:#fff1f3; border:1px solid #f0cbd1; }.auth-success { color:#3d7019; background:#f0f8e9; border:1px solid #cfe5ba; }.auth-footnote { margin:auto 0 0; padding-top:22px; color:#a1a8b2; font-size:10px; }
@media (max-width:760px) { .auth-page { padding:14px; align-items:flex-start; }.auth-shell { grid-template-columns:1fr; margin:20px 0; min-height:0; border-radius:18px; }.auth-intro { min-height:260px; padding:27px 25px 24px; }.auth-intro-copy { margin:34px 0 0; }.auth-intro-copy h1 { margin:11px 0 10px; font-size:27px; }.auth-intro-copy p { max-width:none; }.auth-points,.auth-local-note { display:none; }.auth-panel { padding:27px 25px 25px; }.auth-heading { margin:8px 0 22px; }.auth-heading h2 { font-size:24px; } }
</style>
