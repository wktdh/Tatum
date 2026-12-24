import BatchApp from './BatchApp.vue';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(BatchApp);
