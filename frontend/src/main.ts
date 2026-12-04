import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import zhCn from 'element-plus/es/locale/lang/zh-cn'

import App from './App.vue'
import router from './router'

const app = createApp(App)

// Register all Element Plus icons
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component)
}

app.use(createPinia())
app.use(ElementPlus, { locale: zhCn })

async function start() {
  const url = new URL(window.location.href)
  const token = url.searchParams.get('token')
  if (token) {
    const response = await fetch('/api/state?' + new URLSearchParams({ token })).catch(() => null)
    if (response?.ok) {
      url.searchParams.delete('token')
      window.history.replaceState(null, '', url)
    }
  }
  app.use(router)
  app.mount('#app')
}

void start()
