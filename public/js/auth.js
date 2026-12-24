import { reactive } from 'vue';

const LOCAL = { 'X-Tatum-Local': '1' };

export const authState = reactive({
  ready: false,
  user: null,
  requiresSetup: false,
  loading: false,
  error: '',
});

async function parse(res) {
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const err = new Error(data?.error || `认证请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function ensureAuth() {
  if (authState.ready) return authState.user;
  authState.loading = true;
  try {
    const data = await parse(await fetch('/api/auth/me', { credentials: 'same-origin' }));
    authState.user = data.user || null;
    authState.requiresSetup = Boolean(data.requiresSetup);
    authState.error = '';
    authState.ready = true;
    return authState.user;
  } finally {
    authState.loading = false;
  }
}

async function authPost(path, body) {
  return parse(await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify(body),
  }));
}

export async function login(username, password) {
  const data = await authPost('/api/auth/login', { username, password });
  authState.user = data.user || null;
  authState.requiresSetup = false;
  authState.ready = true;
  return authState.user;
}

export async function register(username, password) {
  const data = await authPost('/api/auth/register', { username, password });
  authState.user = data.user || null;
  authState.requiresSetup = false;
  authState.ready = true;
  return authState.user;
}

export async function setupAdmin(username, password, setupCode) {
  const data = await authPost('/api/auth/setup', { username, password, setupCode });
  authState.user = data.user || null;
  authState.requiresSetup = false;
  authState.ready = true;
  return authState.user;
}

export async function logout() {
  try {
    await authPost('/api/auth/logout', {});
  } finally {
    authState.user = null;
    authState.ready = true;
  }
}

export function markLoggedOut() {
  authState.user = null;
  authState.ready = true;
}

export function currentUserId() {
  return authState.user?.id || 'anonymous';
}

export async function mountAuthenticated(App, selector = '#app', beforeMount) {
  await ensureAuth().catch((err) => {
    authState.ready = true;
    authState.error = err.message || '无法读取登录状态';
  });
  const { createApp } = await import('vue');
  if (authState.user) {
    if (typeof beforeMount === 'function') await beforeMount(authState.user);
    return createApp(App).mount(selector);
  }
  const { default: AuthApp } = await import('./auth/AuthApp.vue');
  return createApp(AuthApp).mount(selector);
}
