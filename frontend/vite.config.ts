import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [
    vue(),
    AutoImport({
      resolvers: [ElementPlusResolver()],
      imports: ['vue', 'vue-router', 'pinia'],
      dts: 'src/auto-imports.d.ts',
    }),
    Components({
      resolvers: [ElementPlusResolver()],
      dts: 'src/components.d.ts',
    }),
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    host: 'localhost',
    port: 3000,
    strictPort: true,
    proxy: {
      // Exchange the launch token for the Bridge's HttpOnly cookie before
      // Vue Router or any page can issue a management request.
      '/__bridge/open': {
        target: 'http://127.0.0.1:51847',
        changeOrigin: true,
        rewrite: (path) => path.replace('/__bridge/open', '/'),
      },
      '/api': {
        target: 'http://127.0.0.1:51847',
        changeOrigin: true,
      },
    },
  },
})
