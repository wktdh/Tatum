import VideoApp from './VideoApp.vue';
import './video.css';
import { mountAuthenticated } from '../auth.js';

await mountAuthenticated(VideoApp);
