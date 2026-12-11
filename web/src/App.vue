<template>
  <div class="startup" :class="{ hidden: !visible }">
    <div class="startup-box">
      <div class="startup-logo">🗺️ 亲属关系地图</div>

      <!-- 登录 / 注册 -->
      <div v-if="view === 'auth'">
        <div class="startup-sub">{{ isLogin ? '登录后使用你的档案' : '注册一个新账号（数据保存在服务器）' }}</div>
        <input
          v-model="username"
          class="ws-input"
          placeholder="用户名"
          maxlength="32"
          autocomplete="username"
        />
        <input
          v-model="password"
          class="ws-input"
          type="password"
          :placeholder="isLogin ? '密码' : '密码（至少 6 位）'"
          maxlength="128"
          :autocomplete="isLogin ? 'current-password' : 'new-password'"
          @keyup.enter="submitAuth"
        />
        <div class="auth-error">{{ error }}</div>
        <div class="ws-form-btns">
          <button type="button" class="btn-confirm" :disabled="busy" @click="submitAuth">
            {{ busy ? '请稍候…' : (isLogin ? '登录' : '注册') }}
          </button>
        </div>
        <button type="button" class="auth-switch" @click="toggleMode">
          {{ isLogin ? '没有账号？注册' : '已有账号？登录' }}
        </button>
      </div>

      <!-- 档案选择 -->
      <div v-else>
        <div class="ws-user-bar">
          <span class="ws-user-name">👤 <b>{{ user ? user.username : '-' }}</b></span>
          <button type="button" class="ws-logout" @click="logout">退出登录</button>
        </div>
        <div class="startup-sub">选择档案进入</div>

        <div class="ws-list">
          <div
            v-for="a in archives"
            :key="a.id"
            class="ws-card"
            role="button"
            tabindex="0"
            @click="enter(a.id)"
            @keydown.enter.prevent="enter(a.id)"
          >
            <span class="ws-card-emoji">{{ a.emoji || '🏡' }}</span>
            <span class="ws-card-info">
              <div class="ws-card-name">{{ a.name }}</div>
              <div class="ws-card-meta">{{ metaText(a) }}</div>
            </span>
            <button
              v-if="a.is_owner"
              type="button"
              class="ws-card-del"
              title="删除档案"
              @click.stop="remove(a)"
            >✕</button>
          </div>
          <div v-if="!archives.length" class="ws-empty">还没有档案，点下方「新建档案」开始</div>
        </div>

        <!-- 新建档案 -->
        <div v-if="createOpen" class="ws-create-form">
          <input v-model="newName" class="ws-input" placeholder="档案名（如：我们家）" maxlength="20" />
          <div class="ws-emoji-row">
            <button
              v-for="e in emojis"
              :key="e"
              type="button"
              class="ws-emoji"
              :class="{ picked: newEmoji === e }"
              @click="newEmoji = e"
            >{{ e }}</button>
          </div>
          <div class="ws-form-btns">
            <button type="button" class="btn-cancel" :disabled="busy" @click="closeCreate">取消</button>
            <button type="button" class="btn-confirm" :disabled="busy" @click="create">创建</button>
          </div>
        </div>

        <!-- 兑换分享码 -->
        <div v-else-if="redeemOpen" class="ws-create-form">
          <input
            v-model="redeemInput"
            class="ws-input"
            placeholder="输入分享码（不区分大小写）"
            maxlength="16"
            @keyup.enter="submitRedeem"
          />
          <div class="ws-form-btns">
            <button type="button" class="btn-cancel" :disabled="busy" @click="closeRedeem">取消</button>
            <button type="button" class="btn-confirm" :disabled="busy" @click="submitRedeem">加入</button>
          </div>
        </div>

        <template v-else>
          <button type="button" class="ws-new-btn" @click="createOpen = true">＋ 新建档案</button>
          <button type="button" class="ws-new-btn ws-join-btn" @click="redeemOpen = true">🔗 用分享码加入</button>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { api, clearSession, session, setSession } from './api'

const visible = ref(true)
const view = ref('auth')
const authMode = ref('login')
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)
const entering = ref(false)
const user = ref(session.user)
const archives = ref([])
const forceList = ref(false)
const createOpen = ref(false)
const newName = ref('')
const newEmoji = ref('🏡')
const redeemOpen = ref(false)
const redeemInput = ref('')
const emojis = ['🏡', '👨‍👩‍👧', '🌳', '🏠', '👨‍👦', '🌸']

const isLogin = computed(() => authMode.value === 'login')

function toast(msg, ms) {
  if (typeof window.toast === 'function') window.toast(msg, ms)
}

function toggleMode() {
  authMode.value = isLogin.value ? 'register' : 'login'
  error.value = ''
}

async function submitAuth() {
  if (busy.value) return
  error.value = ''
  if (!username.value.trim()) { error.value = '请输入用户名'; return }
  if (password.value.length < 6) { error.value = '密码至少 6 位'; return }
  busy.value = true
  try {
    const r = await api('/api/' + (isLogin.value ? 'login' : 'register'), {
      method: 'POST',
      body: { username: username.value.trim(), password: password.value },
    })
    setSession(r.token, r.user)
    user.value = r.user
    password.value = ''
    await loadArchives()
    afterLogin()
  } catch (e) {
    error.value = e.message || '操作失败'
  } finally {
    busy.value = false
  }
}

async function loadArchives() {
  const r = await api('/api/archives')
  archives.value = (r && r.archives) || []
  return archives.value
}

function afterLogin() {
  if (archives.value.length === 1 && !forceList.value) {
    enter(archives.value[0].id)
  } else {
    view.value = 'archives'
    visible.value = true
  }
}

function metaText(a) {
  const parts = [(a.person_count || 0) + ' 人']
  if (!a.is_owner) {
    parts.push('来自 ' + (a.owner_name || '他人'))
    parts.push(a.can_edit ? '可编辑' : '只读')
  }
  return parts.join(' · ')
}

function waitForLegacy() {
  return new Promise((resolve, reject) => {
    if (typeof window.enterWorkspace === 'function' && typeof window.loadArchives === 'function') {
      return resolve()
    }
    let n = 0
    const timer = setInterval(() => {
      if (typeof window.enterWorkspace === 'function' && typeof window.loadArchives === 'function') {
        clearInterval(timer)
        resolve()
      } else if (++n > 200) {
        clearInterval(timer)
        reject(new Error('地图模块加载失败，请刷新页面'))
      }
    }, 50)
  })
}

async function enter(id) {
  if (entering.value) return
  entering.value = true
  error.value = ''
  try {
    await waitForLegacy()
    setSession(session.token, user.value || session.user)
    await window.loadArchives()
    await window.enterWorkspace(id)
    visible.value = false
  } catch (e) {
    visible.value = true
    if (e && e.status === 401) {
      clearSession()
      user.value = null
      view.value = 'auth'
      error.value = '登录已过期，请重新登录'
    } else {
      view.value = 'archives'
      error.value = e && e.message ? e.message : '打开档案失败'
    }
  } finally {
    entering.value = false
  }
}

function closeCreate() {
  createOpen.value = false
  newName.value = ''
  newEmoji.value = '🏡'
}

async function create() {
  if (busy.value) return
  const name = newName.value.trim() || '我们的家'
  busy.value = true
  try {
    const r = await api('/api/archives', { method: 'POST' })
    await api('/api/archives/' + encodeURIComponent(r.id), {
      method: 'PATCH',
      body: { name, emoji: newEmoji.value },
    })
    closeCreate()
    await loadArchives()
    await enter(r.id)
  } catch (e) {
    toast('新建档案失败：' + e.message)
  } finally {
    busy.value = false
  }
}

async function remove(a) {
  if (!confirm('删除档案「' + a.name + '」？其全部数据将被清除，不可恢复。')) return
  try {
    await api('/api/archives/' + encodeURIComponent(a.id), { method: 'DELETE' })
    await loadArchives()
    toast('已删除档案')
  } catch (e) {
    toast('删除失败：' + e.message)
  }
}

function closeRedeem() {
  redeemOpen.value = false
  redeemInput.value = ''
}

async function submitRedeem() {
  const code = redeemInput.value.trim()
  if (!code) { toast('请输入分享码'); return }
  busy.value = true
  try {
    const r = await api('/api/share-codes/redeem', { method: 'POST', body: { code } })
    closeRedeem()
    await loadArchives()
    view.value = 'archives'
    visible.value = true
    const a = archives.value.find(function (x) { return x.id === r.archiveId })
    toast('已加入「' + (a ? a.name : '分享的档案') + '」', 3000)
  } catch (e) {
    toast('兑换失败：' + e.message)
  } finally {
    busy.value = false
  }
}

async function logout() {
  try {
    await api('/api/logout', { method: 'POST' })
  } catch (e) {}
  clearSession()
  location.reload()
}

// 旧地图侧栏「切换」会调用这个入口
function openArchives() {
  forceList.value = true
  visible.value = true
  view.value = 'archives'
  loadArchives().catch(function (e) { error.value = e.message })
}

function hide() {
  visible.value = false
}

async function bootstrap() {
  if (!session.token) {
    view.value = 'auth'
    return
  }
  try {
    const me = await api('/api/me')
    user.value = me.user
    setSession(session.token, me.user)
    await loadArchives()
    afterLogin()
  } catch (e) {
    if (e.status === 401) {
      clearSession()
      user.value = null
      view.value = 'auth'
    } else {
      error.value = '连接服务器失败：' + e.message
      view.value = 'auth'
    }
  }
}

onMounted(() => {
  window.kinmapShell = { openArchives, hide }
  bootstrap()
})
</script>