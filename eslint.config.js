// ESLint 9 扁平配置（Phase 0 基础规则）。
// 目标：作为安全网发现明显错误（未定义变量、重复键、无效正则等），
// 不对现有代码施加风格改造；历史遗留告警以 warn 呈现，新代码应尽量不新增。
import js from '@eslint/js';
import globals from 'globals';
import pluginVue from 'eslint-plugin-vue';

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'data/**',
      'build/**',
      'release/**',
      'output/**',
      'tmp/**',
      'skills/custom-*/**',
      'public/**/*.min.js',
      '.workbuddy/**',
    ],
  },

  js.configs.recommended,

  // 通用规则调整
  // 说明：
  // - no-control-regex：tags/params 清洗正则大量使用 \x00-\x1f 控制字符范围，属于有意写法
  // - no-undef：Phase 0 基线里有 1 处历史遗留的未定义标识符（scripts/test-image-reference.mjs 的
  //   nativeAppFetch），不改业务代码的前提下先降为 warn，待后续修复后恢复为 error
  {
    files: ['**/*.{js,mjs,vue}'],
    rules: {
      'no-control-regex': 'off',
    },
  },

  // 服务端与核心模块（Node ESM）
  {
    files: ['server.mjs', 'server/**/*.mjs', 'lib/**/*.mjs', 'providers/**/*.mjs', 'vite.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, __TATUM_PACKAGED__: 'readonly' },
    },
    rules: {
      // 历史代码存在大量未使用变量/参数，先以警告呈现，避免阻塞门禁
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      // 允许 `catch {}` 静默兜底与空块
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-undef': 'warn',
    },
  },

  // 脚本（Node ESM，含测试与打包脚本）
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, __TATUM_PACKAGED__: 'readonly' },
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-undef': 'warn',
    },
  },

  // 前端普通脚本（浏览器 ESM）
  {
    files: ['public/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, __TATUM_PACKAGED__: 'readonly' },
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-undef': 'warn',
    },
  },

  // 前端 Vue 单文件组件：采用 essential 规则并放宽为警告
  ...pluginVue.configs['flat/essential'].map((config) => ({
    ...config,
    files: ['public/js/**/*.vue'],
    languageOptions: {
      ...(config.languageOptions || {}),
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
    },
  })),
  {
    files: ['public/js/**/*.vue'],
    rules: {
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      // 模板与脚本中历史遗留的非空断言类规则降为警告，不阻塞门禁
      'vue/multi-word-component-names': 'off',
      'vue/no-mutating-props': 'warn',
      'vue/no-v-html': 'off',
    },
  },
];
