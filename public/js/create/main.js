// 创作页入口：先恢复草稿与配置，再挂载 Vue 应用
import { createApp } from 'vue';
import CreateApp from './CreateApp.vue';
import { initCreateState } from './state.js';

await initCreateState();
createApp(CreateApp).mount('#app');
