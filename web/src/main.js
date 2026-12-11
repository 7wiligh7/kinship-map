import { createApp } from 'vue'
import App from './App.vue'

// Vue 负责账号 / 档案 / 分享入口；地图工作区暂时由 public/legacy/app.js 承载。
createApp(App).mount('#startup')