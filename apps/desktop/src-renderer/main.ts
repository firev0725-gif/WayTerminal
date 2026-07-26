import { createApp } from 'vue';

import App from './App.vue';
import { initializeDocumentTheme } from './composables/app-theme';
import './styles.css';

initializeDocumentTheme();

createApp(App).mount('#app');
