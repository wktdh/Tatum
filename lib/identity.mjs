// 请求级身份上下文：后台异步任务沿用创建者身份；无 HTTP 上下文仅供旧本机数据/内部脚本使用。
import { AsyncLocalStorage } from 'node:async_hooks';
const context = new AsyncLocalStorage();
export const LEGACY_OWNER = 'local-legacy';
export const runAs = (user, fn) => context.run(user, fn);
export const currentIdentity = () => context.getStore() || { id: LEGACY_OWNER, role: 'local' };
export const ownerId = () => currentIdentity().id;
export const owns = (item) => Boolean(item) && (item.userId || LEGACY_OWNER) === ownerId();
export function assertOwns(item, message = '资源不存在或无权访问') {
  if (!owns(item)) throw Object.assign(new Error(message), { statusCode: 404, code: 'NOT_FOUND' });
  return item;
}
