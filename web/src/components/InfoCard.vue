<template>
  <div class="info-card" :class="{ show: !!place }">
    <div class="info-card-header">
      <div>
        <span class="info-card-name">{{ place ? place.name : '-' }}</span>
        <span v-if="place && place.people && place.people.length" class="kin-badge">{{ place.people.length }} 人</span>
      </div>
      <button type="button" class="close-btn" aria-label="关闭地点卡" @click="$emit('close')">×</button>
    </div>
    <div class="info-card-titles">{{ place ? (place.note || '') : '' }}</div>

    <div class="rel-list-title">这个地点的称谓（只读，修改点「编辑地点」）</div>
    <div class="place-people">
      <div v-if="!people.length" class="rel-empty">这个地点还没有称谓，点下面「+ 称谓」添加</div>
      <div v-for="p in people" :key="p.id" class="place-person">
        <span class="pp-name">
          {{ p.name }}
          <span v-if="labelOf(p.id)" class="kin-badge">{{ labelOf(p.id) }}</span>
        </span>
        <span class="pp-meta">{{ metaOf(p) }}</span>
        <button
          type="button"
          class="pp-del"
          title="删除人物"
          :aria-label="'删除人物 ' + p.name"
          @click="$emit('delete-person', p.id)"
        >×</button>
      </div>
    </div>

    <div class="rel-list-title">人物关系</div>
    <div>
      <div v-if="!relations.length" class="rel-empty">暂无关系，点下方「+ 关系」添加</div>
      <div v-for="r in relations" :key="r.idx" class="rel-item">
        <span class="rel-sentence" title="点击编辑关系" @click="$emit('edit-relation', r.idx)">
          {{ r.fromName }} 是 {{ r.toName }} 的 {{ r.type }}
        </span>
        <span class="rel-actions">
          <button type="button" class="rel-btn" @click="$emit('jump', r.from)">定位</button>
          <button type="button" class="rel-btn del" @click="$emit('delete-relation', r.idx)">删除</button>
        </span>
      </div>
    </div>

    <div class="info-card-buttons">
      <button type="button" class="btn-cancel" @click="$emit('close')">关闭</button>
      <button type="button" class="btn-cancel ro-edit" @click="$emit('add-relation')">+ 关系</button>
      <button type="button" class="btn-confirm ro-edit" @click="$emit('edit')">编辑地点</button>
      <button type="button" class="btn-cancel" @click="$emit('graph')">关系图</button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { computeKinship, personName, store } from '../workspace/store'

const props = defineProps({
  placeId: { type: String, default: null },
})
defineEmits(['close', 'edit', 'delete-person', 'add-relation', 'edit-relation', 'delete-relation', 'jump', 'graph'])

const place = computed(() => {
  if (!props.placeId || !store.data) return null
  const pl = Places.findPlace(store.data, props.placeId)
  if (!pl) return null
  return {
    ...pl,
    people: Places.peopleAt(store.data, pl.id),
  }
})

const people = computed(() => (place.value ? place.value.people : []))
const kinship = computed(() => computeKinship())
const rootId = computed(() => (store.data ? Places.effectiveRootId(store.data) : null))

const relations = computed(() => {
  if (!place.value || !store.data) return []
  return Places.relationsOfPlace(store.data, place.value.id).map((r) => ({
    idx: store.data.relations.indexOf(r),
    from: r.from,
    to: r.to,
    type: r.type,
    fromName: personName(r.from),
    toName: personName(r.to),
  }))
})

function labelOf(id) {
  const k = kinship.value
  if (!k || !k.labels[id]) return ''
  const lab = k.labels[id]
  if (lab.label === personName(id)) return ''
  return lab.label
}

function metaOf(p) {
  const bits = []
  if (p.gender === 'm') bits.push('男')
  else if (p.gender === 'f') bits.push('女')
  if (p.age != null) bits.push(p.age + ' 岁')
  if (p.titles && p.titles.length) {
    const extra = p.titles.filter((x) => x !== p.name)
    if (extra.length) bits.push('手填：' + extra.join('、'))
  }
  return bits.join(' · ')
}
</script>