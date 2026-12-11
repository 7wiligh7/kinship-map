<template>
  <div class="modal data-modal" :class="{ show: open }" role="dialog" aria-modal="true">
    <div class="modal-content data-content">
      <div class="modal-header">
        <span class="modal-title">数据一览</span>
        <span class="data-counts">
          地点 {{ counts.places }} · 人物 {{ counts.persons }} · 关系 {{ counts.relations }}
        </span>
      </div>

      <div class="data-tabs">
        <button type="button" :class="{ active: tab === 'places' }" @click="tab = 'places'">地点</button>
        <button type="button" :class="{ active: tab === 'persons' }" @click="tab = 'persons'">称谓条目</button>
        <button type="button" :class="{ active: tab === 'relations' }" @click="tab = 'relations'">人物关系</button>
      </div>

      <div class="data-search">
        <input v-model="q" class="input" :placeholder="placeholder" />
      </div>

      <div class="data-table-wrap">
        <table v-if="tab === 'places'" class="data-table">
          <thead><tr><th>地点名</th><th>所属区域</th><th>人物</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in places" :key="r.id">
              <td>{{ r.name }}<span v-if="r.note" class="data-sub">{{ r.note }}</span></td>
              <td>{{ r.region }}</td>
              <td>{{ r.people }}</td>
              <td class="data-actions">
                <button type="button" class="rel-btn" @click="$emit('locate-place', r.id)">定位</button>
                <button type="button" class="rel-btn ro-edit" @click="$emit('edit-place', r.id)">编辑</button>
                <button type="button" class="rel-btn del ro-edit" @click="$emit('delete-place', r.id)">删除</button>
              </td>
            </tr>
            <tr v-if="!places.length"><td colspan="4" class="data-empty">没有匹配的地点</td></tr>
          </tbody>
        </table>

        <table v-else-if="tab === 'persons'" class="data-table">
          <thead><tr><th>姓名</th><th>称谓</th><th>性别 / 年龄</th><th>所属地点</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in persons" :key="r.id">
              <td>{{ r.name }}</td>
              <td>{{ r.label || '-' }}</td>
              <td>{{ r.meta || '-' }}</td>
              <td>{{ r.place }}</td>
              <td class="data-actions">
                <button v-if="r.placeId" type="button" class="rel-btn" @click="$emit('jump', r.id)">定位</button>
                <button v-if="r.id !== rootId" type="button" class="rel-btn del ro-edit" @click="$emit('delete-person', r.id)">删除</button>
              </td>
            </tr>
            <tr v-if="!persons.length"><td colspan="5" class="data-empty">没有匹配的人物</td></tr>
          </tbody>
        </table>

        <table v-else class="data-table">
          <thead><tr><th>关系</th><th>类型</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in relations" :key="r.idx">
              <td>{{ r.fromName }} 是 {{ r.toName }} 的 {{ r.type }}</td>
              <td>{{ r.type }}</td>
              <td class="data-actions">
                <button type="button" class="rel-btn ro-edit" @click="$emit('edit-relation', r.idx)">编辑</button>
                <button type="button" class="rel-btn del ro-edit" @click="$emit('delete-relation', r.idx)">删除</button>
              </td>
            </tr>
            <tr v-if="!relations.length"><td colspan="3" class="data-empty">没有匹配的关系</td></tr>
          </tbody>
        </table>
      </div>

      <div class="modal-buttons">
        <button type="button" class="btn-cancel" @click="$emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { computeKinship, effectiveRootId, personName, store } from '../workspace/store'

defineProps({ open: { type: Boolean, default: false } })
defineEmits([
  'close', 'locate-place', 'edit-place', 'delete-place',
  'jump', 'delete-person', 'edit-relation', 'delete-relation',
])

const tab = ref('places')
const q = ref('')

const rootId = computed(() => effectiveRootId())
const kinship = computed(() => computeKinship())

const counts = computed(() => ({
  places: store.data ? store.data.places.length : 0,
  persons: store.data ? store.data.persons.length : 0,
  relations: store.data ? store.data.relations.length : 0,
}))

const placeholder = computed(() => ({
  places: '搜索地点名 / 备注',
  persons: '搜索姓名 / 称谓',
  relations: '搜索姓名 / 关系类型',
}[tab.value]))

const places = computed(() => {
  if (!store.data) return []
  const needle = q.value.trim().toLowerCase()
  return store.data.places.map((pl) => {
    const region = store.data.regions.filter((r) => r.id === pl.regionId)[0]
    return {
      id: pl.id,
      name: pl.name,
      note: pl.note || '',
      region: region ? region.name : '-',
      people: Places.peopleCount(store.data, pl.id),
    }
  }).filter((r) => !needle || (r.name + r.note + r.region).toLowerCase().includes(needle))
})

const persons = computed(() => {
  if (!store.data) return []
  const needle = q.value.trim().toLowerCase()
  return store.data.persons.map((p) => {
    const pl = p.placeId ? Places.findPlace(store.data, p.placeId) : null
    const lab = kinship.value && kinship.value.labels[p.id] ? kinship.value.labels[p.id] : null
    const bits = []
    if (p.gender === 'm') bits.push('男')
    else if (p.gender === 'f') bits.push('女')
    if (p.age != null) bits.push(p.age + ' 岁')
    return {
      id: p.id,
      name: p.name,
      label: lab ? lab.label : '',
      meta: bits.join(' · '),
      place: pl ? pl.name : '-',
      placeId: p.placeId,
    }
  }).filter((r) => !needle || (r.name + ' ' + r.label + ' ' + r.place).toLowerCase().includes(needle))
})

const relations = computed(() => {
  if (!store.data) return []
  const needle = q.value.trim().toLowerCase()
  return store.data.relations.map((r, idx) => ({
    idx,
    id: idx,
    from: r.from,
    to: r.to,
    type: r.type,
    fromName: personName(r.from),
    toName: personName(r.to),
  })).filter((r) => !needle || (r.fromName + r.toName + r.type).toLowerCase().includes(needle))
})
</script>