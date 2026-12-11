<template>
  <div class="place-search-wrap">
    <div class="place-search">
      <input
        ref="inputEl"
        v-model="query"
        class="place-input"
        placeholder="地名 / 纬度,经度 / 粘贴拾取坐标"
        aria-label="搜索地名或输入坐标"
        @keyup.enter="search"
      />
      <button type="button" class="place-btn" :disabled="busy" @click="search">搜索</button>
      <button type="button" class="place-btn key-btn" title="搜索源设置（高德/天地图 key，免费）" aria-label="搜索源设置" @click="openKeys()">⚙</button>
    </div>

    <div v-if="busy && !results.length" class="place-empty">搜索中…</div>

    <div v-if="results.length" class="place-results">
      <div
        v-for="(r, i) in results"
        :key="i"
        class="place-item"
        role="button"
        tabindex="0"
        title="跳转到该位置并适配比例尺，不建区域"
        @click="$emit('fly', r)"
      >
        <span v-if="r.src" class="place-src">{{ r.src }}</span>
        <span class="place-name">{{ r.name }}</span>
        <span v-if="r.address" class="place-addr">{{ r.address }}</span>
      </div>
      <div class="place-empty">点结果跳转并按结果范围适配缩放，不建区域；要建区域请用「地图上框选新区域」。</div>
    </div>

    <div v-if="error" class="place-error">
      <div class="place-error-title">{{ error.title }}</div>
      <div class="place-error-detail">{{ error.detail }}</div>
      <div class="place-error-actions">
        <button type="button" class="place-act primary" @click="$emit('draw')">在地图上框选区域</button>
        <button type="button" class="place-act" @click="hintCoords">粘贴坐标</button>
        <button type="button" class="place-act" @click="openKeys()">填 key</button>
        <button type="button" class="place-act" @click="openKeys(true)">检测搜索源</button>
        <button type="button" class="place-act" @click="retry">{{ error.retryLabel }}</button>
      </div>
      <div class="place-error-foot">也可以直接用「＋ 地图上框选新区域」手动划定。</div>
    </div>

    <div v-else-if="emptyText" class="place-empty">{{ emptyText }}</div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { store, toast } from '../workspace/store'

defineEmits(['fly', 'draw'])

const query = ref('')
const results = ref([])
const busy = ref(false)
const error = ref(null)
const emptyText = ref('')
const inputEl = ref(null)

function openKeys(check) {
  store.keySettings.open = true
  store.keySettings.msg = ''
  store.keySettings.check = !!check
}

function hintCoords() {
  if (inputEl.value) {
    inputEl.value.focus()
    inputEl.value.select()
  }
  toast('输入「经度,纬度」如 112.56,24.99；高德拾取器复制的加 g: 前缀会自动纠偏', 5000)
}

function search() {
  const q = query.value.trim()
  results.value = []
  error.value = null
  emptyText.value = ''
  if (!q) return
  busy.value = true
  GeoSearch.geocode(q, (list) => {
    results.value = list || []
  }).then((list) => {
    busy.value = false
    results.value = list || []
    if (!list || !list.length) {
      emptyText.value = '没有找到「' + q + '」' + '\n可以写全一点（如「星子镇 连州」），或直接在地图上点选位置。'
    }
  }).catch((e) => {
    busy.value = false
    error.value = explainError(e)
  })
}

function explainError(e) {
  const msg = String((e && e.message) || '')
  const details = (e && e.details) || []
  const kinds = details.map((d) => d.kind)
  const hasTimeout = kinds.indexOf('timeout') >= 0
  const hasNetwork = kinds.indexOf('network') >= 0
  const cancelled = !!(e && e.cancelled)
  const noSource = !!(e && e.noSource)
  const noResult = !details.length && /无结果/.test(msg)
  let title
  let detail
  let retryLabel = '重试'
  if (cancelled) {
    title = '已取消等待'
    detail = '免 key 的境外搜索源在境内要 30~60 秒才有响应。不想等的话：配置高德 key（秒回）、开代理，或直接手动定位。'
  } else if (noSource) {
    title = '搜索源暂时不可用'
    detail = '所有搜索源刚失败过（20 分钟内不再自动尝试）。点「重试」可立即再试；也可以先「检测搜索源」看看到底是哪些源不通。'
  } else if (hasTimeout && !hasNetwork) {
    title = '搜索源响应超时'
    detail = '免 key 的境外搜索源在境内很慢（实测 Photon 约 48 秒才返回），按 5 秒超时判定为失败。点「耐心重试」会用长超时等它；配置高德 key 则是 0.3 秒。'
    retryLabel = '耐心重试'
  } else if (hasNetwork) {
    title = '连不上搜索源'
    detail = '免 key 的地名服务在你这里 TCP 不通（通常需要代理）。可开启代理，或配置高德/天地图 key（国内直连）。'
  } else if (noResult) {
    title = '没有找到这个地名'
    detail = '换个写法试试（如「星子镇 连州」），或直接用下面的方式定位：'
  } else {
    title = '搜索没有成功'
    detail = msg
  }
  return { title, detail, retryLabel }
}

function retry() {
  GeoSearch.reviveSources()
  search()
}

defineExpose({ focus: () => inputEl.value && inputEl.value.focus() })
</script>