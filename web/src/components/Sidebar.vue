<template>
  <div class="sidebar" :class="{ show: open }">
    <div class="sidebar-header">
      <span class="sidebar-title">亲属关系地图</span>
      <button type="button" class="close-btn" aria-label="关闭侧栏" @click="$emit('close')">×</button>
    </div>

    <div class="ws-bar">
      <span class="ws-bar-emoji">{{ archive ? (archive.emoji || '🏡') : '🏡' }}</span>
      <span class="ws-bar-name">{{ archive ? archive.name : '档案' }}</span>
      <span class="save-status" :class="saveStatus">{{ saveText }}</span>
      <button type="button" class="ws-bar-switch" @click="$emit('switch-archive')">切换</button>
      <button v-if="archive && archive.is_owner" type="button" class="ws-bar-switch ws-bar-setting" title="档案设置" @click="$emit('archive-settings')">⚙</button>
    </div>

    <div class="region-box">
      <div class="region-label">当前区域</div>
      <div class="region-current">{{ mapState.regionName }}</div>
      <div class="region-list">
        <div
          v-for="r in regions"
          :key="r.id"
          class="region-item"
          :class="{ active: r.id === activeRegionId }"
          role="button"
          tabindex="0"
          @click="$emit('switch-region', r.id)"
          @keydown.enter.prevent="$emit('switch-region', r.id)"
        >
          <span class="region-item-name">{{ r.name }}</span>
          <button
            type="button"
            class="region-item-del"
            title="删除区域"
            :aria-label="'删除区域 ' + r.name"
            @click.stop="$emit('delete-region', r.id)"
          >✕</button>
        </div>
      </div>

      <PlaceSearch ref="placeSearch" @fly="$emit('fly', $event)" @draw="$emit('draw')" />

      <button type="button" class="region-add ro-edit" @click="$emit('draw')">＋ 地图上框选新区域</button>
      <button
        type="button"
        class="region-add offline-add"
        title="把当前区域的瓦片下到本地；已打开的页面断网也能看（页面本身首次打开仍需联网）"
        @click="$emit('offline')"
      >⤓ 缓存本区离线图</button>
    </div>

    <div class="sidebar-menu">
      <button type="button" class="menu-item ro-edit" @click="$emit('add-place')">
        <span class="menu-icon" aria-hidden="true">📍</span>
        <span class="menu-text">添加地点</span>
      </button>
      <button type="button" class="menu-item" @click="$emit('graph')">
        <span class="menu-icon" aria-hidden="true">👥</span>
        <span class="menu-text">人物关系图</span>
      </button>
      <button type="button" class="menu-item" @click="$emit('data-panel')">
        <span class="menu-icon" aria-hidden="true">📋</span>
        <span class="menu-text">数据一览</span>
      </button>
      <button type="button" class="menu-item ro-edit" @click="$emit('import')">
        <span class="menu-icon" aria-hidden="true">📥</span>
        <span class="menu-text">导入数据</span>
      </button>
      <button type="button" class="menu-item" @click="$emit('export')">
        <span class="menu-icon" aria-hidden="true">📤</span>
        <span class="menu-text">导出数据</span>
      </button>
      <button type="button" class="menu-item" @click="$emit('share')">
        <span class="menu-icon" aria-hidden="true">🔗</span>
        <span class="menu-text">分享档案</span>
      </button>
      <button type="button" class="menu-item ro-edit" @click="$emit('clear-all')">
        <span class="menu-icon" aria-hidden="true">🗑️</span>
        <span class="menu-text">清除所有数据</span>
      </button>
    </div>

    <div class="sidebar-footer">
      <div class="account-bar">
        <span class="account-name">{{ user ? user.username : '-' }}</span>
        <button type="button" class="account-logout" @click="$emit('logout')">退出</button>
      </div>
      <span class="version">v1.10 · 构建 {{ build }}（地点/称谓模型 · 蛛网关系图 · 世代圈层 · 点节点加关系）</span>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import PlaceSearch from './PlaceSearch.vue'
import { mapState } from '../workspace/map'

const props = defineProps({
  open: { type: Boolean, default: false },
  archive: { type: Object, default: null },
  saveStatus: { type: String, default: '' },
  regions: { type: Array, default: () => [] },
  activeRegionId: { type: String, default: null },
  user: { type: Object, default: null },
})

defineEmits([
  'close', 'switch-archive', 'archive-settings', 'share', 'logout', 'add-place', 'graph',
  'data-panel', 'import', 'export', 'clear-all', 'switch-region', 'delete-region', 'draw', 'offline', 'fly',
])

const placeSearch = ref(null)
const build = (typeof CONFIG !== 'undefined' && CONFIG.BUILD) || '?'
const saveText = computed(() => ({
  saved: '已保存', saving: '保存中…', error: '保存失败', conflict: '有冲突', readonly: '只读',
}[props.saveStatus] || ''))

defineExpose({ focusPlaceSearch: () => placeSearch.value && placeSearch.value.focus() })
</script>