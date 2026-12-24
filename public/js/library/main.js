import LibraryApp from './LibraryApp.vue';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(LibraryApp);
