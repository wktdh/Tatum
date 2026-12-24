// 创作页入口：先恢复草稿与配置，再挂载 Vue 应用
import CreateApp from './CreateApp.vue';
import { initCreateState } from './state.js';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(CreateApp, '#app', initCreateState);
