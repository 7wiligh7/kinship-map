<template>
  <div class="search-results" :class="{ show: open }">
    <div v-if="query && !results.length" class="search-empty">没有匹配「{{ query }}」的人</div>
    <div
      v-for="r in results"
      :key="r.id"
      class="search-item"
      role="button"
      tabindex="0"
      @click="jump(r.id)"
      @keydown.enter.prevent="jump(r.id)"
    >
      <span class="search-item-name">{{ r.name }}</span>
      <span class="search-item-title">{{ r.sub }}</span>
    </div>
  </div>
  <div class="search-bar">
    <span class="search-icon" aria-hidden="true">🔍</span>
    <input
      v-model="query"
      class="search-input"
      placeholder="搜索亲戚姓名/称谓..."
      aria-label="搜索亲戚姓名或称谓"
      @input="onInput"
      @keydown.esc="clear"
    />
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { computeKinship, store } from '../workspace/store'

const emit = defineEmits(['jump'])
const query = ref('')
const results = ref([])
const open = ref(false)

function onInput() {
  const q = query.value.trim()
  if (!q) { clear(); return }
  if (!store.data) return
  const k = computeKinship()
  const list = []
  store.data.persons.forEach((p) => {
    const lab = k && k.labels[p.id] ? k.labels[p.id] : null
    const label = lab ? lab.label : ''
    const alias = lab && lab.alias ? lab.alias : []
    const hit = p.name.indexOf(q) > -1 ||
      (label && label.indexOf(q) > -1) ||
      alias.some((a) => a.indexOf(q) > -1) ||
      p.titles.some((t) => t.indexOf(q) > -1)
    if (hit) list.push({ id: p.id, name: p.name, label, alias: alias, titles: p.titles })
  })
  results.value = list.slice(0, 20).map((r) => ({
    id: r.id,
    name: r.name,
    sub: r.label
      ? r.label + (r.alias.length ? '（又叫 ' + r.alias.slice(0, 2).join(' / ') + '）' : '')
      : (r.titles || []).join(' / '),
  }))
  open.value = true
}

function jump(id) {
  emit('jump', id)
  clear()
}

function clear() {
  query.value = ''
  results.value = []
  open.value = false
}
</script>