<template>
  <div v-if="!inWorkspace" class="startup">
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
        <div v-if="error" class="auth-error">{{ error }}</div>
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

          <div class="ws-place-pick">
            <label class="label">主要居住地（可选）</label>
            <div class="ws-place-line">
              <input
                v-model="placeQuery"
                class="ws-input"
                placeholder="地名 / 纬度,经度"
                @keyup.enter="searchNewPlace"
              />
              <button type="button" class="ws-place-search" :disabled="placeBusy" @click="searchNewPlace">
                {{ placeBusy ? '…' : '搜索' }}
              </button>
            </div>
            <div v-if="placeResults.length" class="ws-place-list">
              <button
                v-for="(r, i) in placeResults"
                :key="i"
                type="button"
                @click="pickNewPlace(r)"
              >
                <span v-if="r.src" class="place-src">{{ r.src }}</span>
                <span class="place-name">{{ r.name }}</span>
                <span v-if="r.address" class="place-addr">{{ r.address }}</span>
              </button>
            </div>
            <div v-if="newPlace" class="ws-place-picked">
              已选：{{ newPlace.name }}
              <button type="button" @click="newPlace = null; placeQuery = ''">×</button>
            </div>
            <div class="label-tip">只用于进入档案后把地图定位到这里，不会自动建区域。</div>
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

  <Workspace
    v-else
    @open-archives="openArchives"
    @open-share="shareOpen = true"
    @logout="logout"
  />

  <ShareDialog
    v-if="shareOpen && store.archive"
    :archive-id="store.archive.id"
    :archive-name="store.archive.name"
    @close="shareOpen = false"
  />
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { api, clearSession, session, setSession } from './api'
import Workspace from './workspace/Workspace.vue'
import ShareDialog from './components/ShareDialog.vue'
import {
  store, openArchive, pendingSavePromise, toast as storeToast, showDialog, esc,
} from './workspace/store'

const inWorkspace = ref(false)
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
const placeQuery = ref('')
const placeResults = ref([])
const placeBusy = ref(false)
const newPlace = ref(null)
const redeemOpen = ref(false)
const redeemInput = ref('')
const shareOpen = ref(false)
const emojis = ['🏡', '👨‍👩‍👧', '🌳', '🏠', '👨‍👦', '🌸']

const isLogin = computed(() => authMode.value === 'login')

function toast(msg, ms) {
  storeToast(msg, ms)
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

async function enter(id) {
  if (entering.value) return
  entering.value = true
  error.value = ''
  try {
    const meta = archives.value.find((a) => a.id === id)
    await openArchive(id, meta)
    inWorkspace.value = true
    forceList.value = false
  } catch (e) {
    store.pendingFly = null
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
  placeQuery.value = ''
  placeResults.value = []
  placeBusy.value = false
  newPlace.value = null
}

async function searchNewPlace() {
  const q = placeQuery.value.trim()
  if (!q || placeBusy.value) return
  placeBusy.value = true
  placeResults.value = []
  try {
    const list = await GeoSearch.geocode(q)
    placeResults.value = list || []
    if (!list || !list.length) toast('没有找到「' + q + '」，可以输入「经度,纬度」')
  } catch (e) {
    toast('搜索失败：' + (e && e.message ? e.message : '请稍后重试'))
  } finally {
    placeBusy.value = false
  }
}

function pickNewPlace(r) {
  newPlace.value = r
  placeQuery.value = r.name
  placeResults.value = []
}

async function create() {
  if (busy.value) return
  const name = newName.value.trim() || '我们的家'
  busy.value = true
  let createdId = null
  try {
    const r = await api('/api/archives', { method: 'POST' })
    createdId = r.id
    await api('/api/archives/' + encodeURIComponent(r.id), {
      method: 'PATCH',
      body: { name, emoji: newEmoji.value },
    })
    const flyTarget = newPlace.value
    closeCreate()
    await loadArchives()
    store.pendingFly = flyTarget
    await enter(r.id)
  } catch (e) {
    toast((createdId ? '档案已创建，但打开失败：' : '新建档案失败：') + e.message)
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
    const a = archives.value.find((x) => x.id === r.archiveId)
    toast('已加入「' + (a ? a.name : '分享的档案') + '」', 3000)
  } catch (e) {
    toast('兑换失败：' + e.message)
  } finally {
    busy.value = false
  }
}

async function openArchives() {
  await pendingSavePromise()
  error.value = ''
  inWorkspace.value = false
  shareOpen.value = false
  forceList.value = true
  view.value = 'archives'
  try {
    await loadArchives()
  } catch (e) {
    error.value = e.message
  }
}

async function logout() {
  try {
    await pendingSavePromise()
    await api('/api/logout', { method: 'POST' })
  } catch (e) {}
  clearSession()
  location.reload()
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
  // 引擎脚本（geo.js）通过全局函数弹窗/提示，绑定到 Vue 的通知层。
  window.showDialog = showDialog
  window.toast = toast
  window.esc = esc
  bootstrap()
})
</script>