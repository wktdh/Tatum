import TemplatesApp from './TemplatesApp.vue';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(TemplatesApp);
