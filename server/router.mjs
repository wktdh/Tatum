// 轻量路由器：按注册顺序匹配「方法 + 路径模式」，支持作用域前缀中间件、作用域 404 回退与统一错误处理。
// 设计目标：替代 server.mjs 中的手写 if 链，保持原有匹配顺序与响应行为不变。
//
// 路径模式：
//   /api/library/items/:id              参数匹配单段（[^/]+）
//   /api/library/items/:id/media        可多段
//   /api/video/assets/:id([a-f0-9-]{36})/media   参数可带正则约束
//   /api/skills/*                       末尾通配（匹配剩余任意内容，不捕获）
//
// 作用域 scope(prefix, { middleware, onError, fallback }, setup)：
//   前缀内路由共享中间件（如本机/归属守卫）；中间件返回 false 表示已响应并终止；
//   fallback 仅在同一作用域所有路由都未命中时执行；onError 捕获作用域内路由抛出的错误。

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compilePattern(pattern) {
  let source = '^';
  const keys = [];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === ':') {
      const rest = pattern.slice(i);
      const m = /^:([A-Za-z_][A-Za-z0-9_]*)(?:\(([^)]+)\))?/.exec(rest);
      if (m) {
        keys.push(m[1]);
        source += `(${m[2] || '[^/]+'})`;
        i += m[0].length;
        continue;
      }
    }
    if (ch === '*') {
      source += '.*';
      i += 1;
      continue;
    }
    source += escapeRegExp(ch);
    i += 1;
  }
  source += '$';
  return { regex: new RegExp(source), keys };
}

function prefixMatches(prefix, pathname) {
  if (!prefix) return true;
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

export function createRouter() {
  const entries = [];
  const scopeStack = [];

  const api = {
    add(method, pattern, handler) {
      const { regex, keys } = compilePattern(pattern);
      const middlewares = scopeStack.flatMap((s) => s.middlewares);
      const errorHandler = [...scopeStack].reverse().find((s) => s.onError)?.onError || null;
      entries.push({
        kind: 'route',
        methods: [].concat(method).map((m) => String(m).toUpperCase()),
        regex,
        keys,
        handler,
        middlewares,
        errorHandler,
      });
      return api;
    },
    get(pattern, handler) {
      return api.add('GET', pattern, handler);
    },
    post(pattern, handler) {
      return api.add('POST', pattern, handler);
    },
    put(pattern, handler) {
      return api.add('PUT', pattern, handler);
    },
    patch(pattern, handler) {
      return api.add('PATCH', pattern, handler);
    },
    delete(pattern, handler) {
      return api.add('DELETE', pattern, handler);
    },
    /** 同一路径多方法（如 GET 与 HEAD） */
    route(methods, pattern, handler) {
      return api.add(methods, pattern, handler);
    },
    /**
     * 注册一个前缀作用域。
     * @param {string} prefix 前缀（/api/library；/api/video/ 形式表示必须带尾斜杠）
     * @param {{ middleware?: Function[], onError?: Function, fallback?: Function }} options
     * @param {Function} setup 在作用域内注册路由
     */
    scope(prefix, options, setup) {
      const scope = {
        prefix,
        middlewares: options?.middleware || [],
        onError: options?.onError || null,
      };
      scopeStack.push(scope);
      try {
        setup(api);
      } finally {
        scopeStack.pop();
      }
      if (options?.fallback) {
        entries.push({
          kind: 'fallback',
          prefix,
          handler: options.fallback,
          middlewares: scope.middlewares,
          errorHandler: scope.onError,
        });
      }
      return api;
    },
    async dispatch(ctx) {
      const method = String(ctx.req.method || 'GET').toUpperCase();
      const pathname = ctx.pathname;
      for (const entry of entries) {
        if (entry.kind === 'route') {
          if (!entry.methods.includes(method)) continue;
          const match = entry.regex.exec(pathname);
          if (!match) continue;
          ctx.params = {};
          entry.keys.forEach((key, index) => {
            ctx.params[key] = match[index + 1];
          });
          return await runEntry(entry, ctx);
        }
        if (!prefixMatches(entry.prefix, pathname)) continue;
        return await runEntry(entry, ctx);
      }
      return false;
    },
    /** 供测试或诊断查看已注册的路由条目 */
    list() {
      return entries.map((entry) =>
        entry.kind === 'route'
          ? { kind: 'route', methods: entry.methods, source: entry.regex.source }
          : { kind: 'fallback', prefix: entry.prefix }
      );
    },
  };

  return api;
}

async function runEntry(entry, ctx) {
  for (const middleware of entry.middlewares) {
    const result = await middleware(ctx);
    if (result === false) return true;
  }
  try {
    await entry.handler(ctx);
  } catch (err) {
    if (entry.errorHandler) await entry.errorHandler(err, ctx);
    else throw err;
  }
  return true;
}
