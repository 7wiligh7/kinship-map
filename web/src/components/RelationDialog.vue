<template>
  <div class="modal" :class="{ show: open }" role="dialog" aria-modal="true" aria-labelledby="relModalTitle">
    <div class="modal-content">
      <div class="modal-header">
        <span id="relModalTitle" class="modal-title">{{ editing ? '编辑关系' : '添加关系' }}</span>
      </div>

      <div class="form-group">
        <label class="label">关系</label>
        <div class="rel-line">
          <select v-model="from" aria-label="关系主体">
            <option v-for="o in options" :key="o.id" :value="o.id">{{ o.label }}</option>
          </select>
          <span>是</span>
          <select v-model="to" aria-label="关系客体">
            <option v-for="o in options" :key="o.id" :value="o.id">{{ o.label }}</option>
          </select>
          <span>的</span>
        </div>
        <div class="rel-line">
          <select v-model="type" aria-label="关系类型">
            <optgroup v-for="g in typeGroups" :key="g.group" :label="g.group">
              <option v-for="t in g.types" :key="t" :value="t">{{ t }}</option>
            </optgroup>
          </select>
        </div>
        <div class="rel-line">
          <button type="button" class="btn-cross-place" :disabled="!crossOptions.length" @click="showCross = !showCross">+ 跨地点关系</button>
          <select v-if="showCross && crossOptions.length" v-model="crossPick" aria-label="选择跨地点" @change="addCross">
            <option value="">选择地点…</option>
            <option v-for="p in crossOptions" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
      </div>

      <div class="modal-buttons">
        <button type="button" class="btn-cancel" @click="$emit('close')">取消</button>
        <button type="button" class="btn-confirm" @click="save">{{ editing ? '保存' : '添加' }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { effectiveRootId, findPerson, peopleAt, store, toast } from '../workspace/store'

const props = defineProps({
  open: { type: Boolean, default: false },
  index: { type: Number, default: null },
  fromId: { type: String, default: null },
  placeId: { type: String, default: null },
})

const emit = defineEmits(['close', 'saved'])

const from = ref('')
const to = ref('')
const type = ref('父亲')
const extraPlaces = ref([])
const crossPick = ref('')
const showCross = ref(false)

const typeGroups = (typeof Kinship !== 'undefined' && Kinship.TYPE_GROUPS) || []
const editing = computed(() => Number.isInteger(props.index) && !!store.data && !!store.data.relations[props.index])
const basePlaceId = computed(() => props.placeId || (props.fromId && findPerson(props.fromId) ? findPerson(props.fromId).placeId : null))

const options = computed(() => {
  if (!store.data) return []
  const ids = []
  const addAt = (pid) => {
    peopleAt(pid).forEach((p) => { if (ids.indexOf(p.id) < 0) ids.push(p.id) })
  }
  if (basePlaceId.value) addAt(basePlaceId.value)
  extraPlaces.value.forEach(addAt)
  if (!ids.length) {
    store.data.persons.forEach((p) => { if (ids.indexOf(p.id) < 0) ids.push(p.id) })
  }
  return ids.map((id) => {
    const p = findPerson(id)
    let label = Places.personLabel(store.data, id)
    if (p && p.placeId && p.placeId !== basePlaceId.value) {
      const pl = Places.findPlace(store.data, p.placeId)
      if (pl) label += '（' + pl.name + '）'
    }
    return { id, label }
  })
})

const crossOptions = computed(() => {
  if (!store.data) return []
  return store.data.places.filter((pl) => pl.id !== basePlaceId.value && extraPlaces.value.indexOf(pl.id) < 0)
})

function setup() {
  if (!props.open || !store.data) return
  extraPlaces.value = []
  showCross.value = false
  crossPick.value = ''
  if (editing.value) {
    const r = store.data.relations[props.index]
    ;[r.from, r.to].forEach((id) => {
      const p = findPerson(id)
      if (p && p.placeId && p.placeId !== basePlaceId.value && extraPlaces.value.indexOf(p.placeId) < 0) {
        extraPlaces.value.push(p.placeId)
      }
    })
  }
  if (editing.value) {
    const r = store.data.relations[props.index]
    from.value = r.from
    to.value = r.to
    type.value = r.type
    return
  }
  const here = basePlaceId.value ? peopleAt(basePlaceId.value) : []
  const focus = props.fromId ? findPerson(props.fromId) : null
  if (focus) {
    from.value = focus.id
    let peer = null
    here.forEach((p) => { if (!peer && p.id !== focus.id) peer = p })
    if (!peer) {
      const other = options.value.find((o) => o.id !== focus.id)
      peer = other ? { id: other.id } : null
    }
    to.value = peer ? peer.id : ''
  } else {
    if (here.length) from.value = here[0].id
    else if (options.value.length) from.value = options.value[0].id
    let other = null
    if (here.length > 1) other = here[1]
    else other = options.value.find((o) => o.id !== from.value) || null
    to.value = other ? other.id : ''
  }
  if (!type.value || !typeGroups.some((g) => g.types.indexOf(type.value) >= 0)) {
    type.value = (typeGroups[0] && typeGroups[0].types[0]) || '父亲'
  }
}

watch(() => [props.open, props.index, props.fromId, props.placeId], setup, { immediate: true })

function addCross() {
  if (!crossPick.value) return
  if (extraPlaces.value.indexOf(crossPick.value) < 0) extraPlaces.value.push(crossPick.value)
  crossPick.value = ''
}

function save() {
  if (!from.value || !to.value) { toast('请选择人物'); return }
  if (from.value === to.value) { toast('不能和自己建立关系'); return }
  if (!type.value) { toast('请选择关系类型'); return }
  const dup = store.data.relations.some((r, i) => (
    i !== (editing.value ? props.index : -1) && r.from === from.value && r.to === to.value && r.type === type.value
  ))
  if (dup) { toast('该关系已存在'); return }
  const wasEditing = editing.value
  if (wasEditing) {
    store.data.relations[props.index] = { from: from.value, to: to.value, type: type.value }
  } else {
    store.data.relations.push({ from: from.value, to: to.value, type: type.value })
  }
  emit('saved', { editing: wasEditing })
  toast(wasEditing ? '已修改关系' : '已添加关系')
}

// 供父组件在「补齐关系网」后无需操作
defineExpose({ rootId: effectiveRootId })
</script>