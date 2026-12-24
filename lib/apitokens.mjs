// 对外 API Token 管理：仅本机页面可以创建、查看、撤销；
// 磁盘只保存 Token 的 SHA-256 哈希与打码前缀，明文只在创建时返回一次。
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ownerId, owns } from './identity.mjs';

export const API_SCOPES = [
  { id: 'image:generate', label: '图片生成' },
  { id: 'video:generate', label: '视频生成' },
  { id: 'library:read', label: '读取素材库' },
  { id: 'library:write', label: '上传素材到素材库' },
];
const SCOPE_IDS = API_SCOPES.map((s) => s.id);
const MAX_TOKENS = 100;

let filePath = '';
let store = [];
let lastUsedFlush = 0;

function hashToken(raw) {
  return createHash('sha256').update(String(raw)).digest('hex');
}

function persist() {
  if (!filePath) return;
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, tokens: store }, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

function normalizeScopes(scopes) {
  const input = Array.isArray(scopes) ? scopes : [];
  return [...new Set(input.map((s) => String(s || '').trim()).filter((s) => SCOPE_IDS.includes(s)))];
}

function publicToken(item) {
  return {
    id: item.id,
    userId: item.userId || 'local-legacy',
    name: item.name,
    scopes: item.scopes,
    prefix: item.prefix,
    createdAt: item.createdAt,
    lastUsedAt: item.lastUsedAt || 0,
  };
}

export function initApiTokens(root) {
  filePath = path.join(root, 'data', 'api-tokens.json');
  try {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.tokens) ? parsed.tokens : [];
      store = list
        .filter((t) => t && typeof t.id === 'string' && typeof t.hash === 'string' && Array.isArray(t.scopes))
        .map((t) => ({
          id: t.id,
          userId: String(t.userId || 'local-legacy'),
          name: String(t.name || '未命名').slice(0, 40),
          scopes: normalizeScopes(t.scopes),
          prefix: String(t.prefix || ''),
          hash: t.hash,
          createdAt: Number(t.createdAt) || 0,
          lastUsedAt: Number(t.lastUsedAt) || 0,
        }));
    }
  } catch (err) {
    console.warn('[api-tokens] 读取失败，按空列表处理：', err.message);
    store = [];
  }
}

export function listApiTokens() {
  return store.filter(owns).map(publicToken).sort((a, b) => b.createdAt - a.createdAt);
}

export function createApiToken(input = {}) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('请填写 Token 名称');
  if (name.length > 40) throw new Error('Token 名称最多 40 个字');
  const scopes = normalizeScopes(input.scopes);
  if (!scopes.length) throw new Error('至少选择一项权限');
  if (store.length >= MAX_TOKENS) throw new Error(`最多创建 ${MAX_TOKENS} 个 Token，请先撤销不用的`);
  const raw = `tt_${randomBytes(24).toString('base64url')}`;
  const now = Date.now();
  const item = {
    id: randomUUID(),
    userId: ownerId(),
    name,
    scopes,
    prefix: raw.slice(0, 10),
    hash: hashToken(raw),
    createdAt: now,
    lastUsedAt: 0,
  };
  store.push(item);
  persist();
  return { token: raw, item: publicToken(item) };
}

export function revokeApiToken(id) {
  const idx = store.findIndex((t) => t.id === id && owns(t));
  if (idx < 0) throw new Error('Token 不存在或已撤销');
  store.splice(idx, 1);
  persist();
  return { id };
}

/** 校验原始 Token：成功返回公开字段记录（含 scopes），失败返回 null；lastUsedAt 每分钟最多落盘一次。 */
export function verifyApiToken(raw) {
  const token = String(raw || '').trim();
  if (!token || !token.startsWith('tt_') || token.length > 128) return null;
  const digest = Buffer.from(hashToken(token), 'hex');
  let found = null;
  for (const item of store) {
    let known;
    try {
      known = Buffer.from(item.hash, 'hex');
    } catch {
      continue;
    }
    if (known.length === digest.length && timingSafeEqual(known, digest)) {
      found = item;
      break;
    }
  }
  if (!found) return null;
  const now = Date.now();
  if (now - (found.lastUsedAt || 0) > 60_000) {
    found.lastUsedAt = now;
    if (now - lastUsedFlush > 5_000) {
      lastUsedFlush = now;
      try {
        persist();
      } catch {}
    }
  }
  return publicToken(found);
}
