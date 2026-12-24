// 本地持久化：IndexedDB 存作品（Blob），不上传任何服务器
import { currentUserId } from './auth.js';

// 库名沿用旧名 vision-studio：程序已更名 Tatum，但改库名会让已有历史记录读不到
const DB_NAME = 'vision-studio';
const STORE = 'works';
const KV = 'kv'; // 通用键值：目前存用户指定的保存文件夹句柄
const VERSION = 2;
const MAX_RECORDS = 120;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id' });
        os.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('本地数据库打开失败'));
    req.onblocked = () => reject(new Error('本地数据库被其他标签页占用，请关闭后刷新'));
  });
  return dbPromise;
}

async function withKv(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, mode);
    let result;
    const req = fn(tx.objectStore(KV));
    if (req) req.onsuccess = () => (result = req.result);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** 读偏好项（如保存文件夹句柄） */
function scopedKey(key) {
  return `user:${currentUserId()}:${key}`;
}

export function getPref(key) {
  return withKv('readonly', (kv) => kv.get(scopedKey(key)));
}

export function setPref(key, value) {
  return withKv('readwrite', (kv) => kv.put(value, scopedKey(key)));
}

export function delPref(key) {
  return withKv('readwrite', (kv) => kv.delete(scopedKey(key)));
}

async function withStore(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    const req = fn(store);
    if (req) req.onsuccess = () => (result = req.result);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function dataUrlToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

export async function add(record) {
  const owned = { ...record, userId: currentUserId() };
  await withStore('readwrite', (store) => store.put(owned));
  await prune();
  return owned;
}

export async function list(limit = 60) {
  const all = await withStore('readonly', (store) => store.getAll());
  return (all || [])
    .filter((item) => (item.userId || 'anonymous') === currentUserId())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

export async function get(id) {
  const item = await withStore('readonly', (store) => store.get(id));
  return item && (item.userId || 'anonymous') === currentUserId() ? item : undefined;
}

export async function remove(id) {
  const item = await get(id);
  if (item) await withStore('readwrite', (store) => store.delete(id));
}

export async function clear() {
  const all = await withStore('readonly', (store) => store.getAll());
  const ids = (all || []).filter((item) => (item.userId || 'anonymous') === currentUserId()).map((item) => item.id);
  await withStore('readwrite', (store) => ids.forEach((id) => store.delete(id)));
}

async function prune() {
  const all = await withStore('readonly', (store) => store.getAll());
  const mine = (all || []).filter((item) => (item.userId || 'anonymous') === currentUserId());
  if (mine.length <= MAX_RECORDS) return;
  const sorted = mine.sort((a, b) => a.createdAt - b.createdAt);
  const stale = sorted.slice(0, mine.length - MAX_RECORDS);
  await withStore('readwrite', (store) => {
    stale.forEach((item) => store.delete(item.id));
  });
}
