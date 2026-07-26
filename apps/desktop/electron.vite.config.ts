import { resolve } from 'node:path';

import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src-main/main.ts')
        },
        external: ['better-sqlite3', 'node-pty']
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: {
        exclude: ['zod']
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src-preload/index.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src-renderer'),
    plugins: [
      vue({
        template: {
          compilerOptions: {
            // Native element from the customizable-select standard; it is not
            // a Vue component.
            isCustomElement: (tag) => tag === 'selectedcontent'
          }
        }
      })
    ],
    server: {
      host: '127.0.0.1'
    },
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src-renderer/index.html')
      }
    }
  }
});
