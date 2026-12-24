import ImageEditorApp from './ImageEditorApp.vue';
import './image-editor.css';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(ImageEditorApp);
