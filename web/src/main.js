import { createApp } from 'vue'
import './style.css'
import App from './App.vue'

// relationship.js 只在项目规则推不出正名时兜底；加载失败也不影响主引擎。
if (typeof KinshipExternal !== 'undefined') KinshipExternal.install()

// Vue 负责全部界面（账号/档案/地图工作区）；地图与引擎逻辑在 web/src/workspace 与 public/legacy。
createApp(App).mount('#app')