<template>
  <Teleport to="body">
    <div class="dialog show" @click.self="$emit('close')">
      <div class="dialog-box">
        <div class="dialog-title">分享档案</div>

        <template v-if="archiveName">
          <div class="dialog-note">当前档案：{{ archiveName }}</div>
        </template>

        <!-- 生成分享码 -->
        <template v-if="!code">
          <div class="dialog-note">生成一个分享码发给对方；对方登录后在「用分享码加入」里输入即可访问这个档案。</div>
          <div class="share-opt">
            <label><input v-model="canEdit" type="checkbox" /> 允许对方编辑（不勾选＝只能查看）</label>
          </div>
          <div class="share-opt">
            <label>有效期：
              <select v-model.number="expires">
                <option :value="24">1 天</option>
                <option :value="72">3 天</option>
                <option :value="168">7 天</option>
                <option :value="720">30 天</option>
              </select>
            </label>
          </div>
          <div v-if="error" class="auth-error">{{ error }}</div>
          <div class="dialog-buttons">
            <button type="button" class="btn-confirm" :disabled="busy" @click="generate">
              {{ busy ? '生成中…' : '生成分享码' }}
            </button>
            <button type="button" class="btn-cancel" :disabled="busy" @click="loadMembers">已分享成员</button>
            <button type="button" class="btn-cancel" @click="$emit('close')">关闭</button>
          </div>
        </template>

        <!-- 分享码结果 -->
        <template v-else>
          <div class="share-code">{{ code.code }}</div>
          <div class="dialog-note">
            有效期至 {{ localTime(code.expires_at) }}，权限：{{ code.can_edit ? '可编辑' : '只读' }}。<br />
            每个分享码只能被一个账号使用一次。
          </div>
          <div class="dialog-buttons">
            <button type="button" class="btn-confirm" @click="copy">复制</button>
            <button type="button" class="btn-cancel" @click="code = null">再生成一个</button>
            <button type="button" class="btn-cancel" @click="$emit('close')">关闭</button>
          </div>
        </template>

        <!-- 成员列表 -->
        <div v-if="members !== null" class="member-list">
          <div class="rel-list-title">已分享成员</div>
          <div v-if="!members.length" class="dialog-note">还没有分享给任何人。</div>
          <div v-for="m in members" :key="m.user_id" class="member-row">
            <span class="member-name">{{ m.username }}</span>
            <span class="member-right">
              <span class="member-perm">{{ m.can_edit ? '可编辑' : '只读' }}</span>
              <button type="button" class="btn-cancel member-del" @click="removeMember(m)">移除</button>
            </span>
          </div>
          <div class="dialog-buttons">
            <button type="button" class="btn-cancel" @click="members = null">收起</button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref } from 'vue'
import { api } from '../api'

const props = defineProps({
  archiveId: { type: String, required: true },
  archiveName: { type: String, default: '' },
})
defineEmits(['close'])

const canEdit = ref(false)
const expires = ref(72)
const busy = ref(false)
const error = ref('')
const code = ref(null)
const members = ref(null)

async function generate() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    code.value = await api('/api/archives/' + encodeURIComponent(props.archiveId) + '/share-code', {
      method: 'POST',
      body: { can_edit: canEdit.value, expires_hours: expires.value },
    })
  } catch (e) {
    error.value = e.message || '生成失败'
  } finally {
    busy.value = false
  }
}

async function loadMembers() {
  if (busy.value) return
  busy.value = true
  try {
    const r = await api('/api/archives/' + encodeURIComponent(props.archiveId) + '/shares')
    members.value = r.shares || []
  } catch (e) {
    error.value = e.message || '获取成员失败'
  } finally {
    busy.value = false
  }
}

async function removeMember(m) {
  if (!confirm('取消与「' + m.username + '」的分享？对方将不能再打开这个档案。')) return
  try {
    await api('/api/archives/' + encodeURIComponent(props.archiveId) + '/shares/' + m.user_id, {
      method: 'DELETE',
    })
    await loadMembers()
  } catch (e) {
    error.value = e.message || '操作失败'
  }
}

function localTime(s) {
  if (!s) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s)
  if (!m) return s
  // 后端存的是 UTC，这里转成本机时区显示
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]))
  return d.toLocaleString('zh-CN', { hour12: false })
}

function copy() {
  if (!code.value) return
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code.value.code).then(
      function () { if (typeof window.toast === 'function') window.toast('已复制') },
      function () { if (typeof window.toast === 'function') window.toast('复制失败，请手动选择') }
    )
  } else if (typeof window.toast === 'function') {
    window.toast('分享码：' + code.value.code)
  }
}
</script>