import { createPinia } from 'pinia';
import { createApp } from 'vue';

import App from './App.vue';
import { initializeDocumentTheme } from './composables/app-theme';
import './styles.css';

initializeDocumentTheme();

createApp(App).use(createPinia()).mount('#app');
