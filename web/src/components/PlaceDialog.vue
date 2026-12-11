<template>
  <div class="modal" :class="{ show: open }" role="dialog" aria-modal="true" aria-labelledby="placeModalTitle">
    <div class="modal-content">
      <div class="modal-header">
        <span id="placeModalTitle" class="modal-title">{{ editing ? '编辑地点' : '添加地点' }}</span>
      </div>

      <div class="form-group">
        <label class="label" for="inputPlaceName">地点名</label>
        <input id="inputPlaceName" v-model="name" class="input" placeholder="如：爷爷家 / 我家 / 外婆家" maxlength="20" />
      </div>

      <div class="form-group">
        <label class="label" for="inputPlaceNote">备注（可选）</label>
        <input id="inputPlaceNote" v-model="note" class="input" placeholder="如：村东头，紧邻水塘" maxlength="40" />
      </div>

      <div class="form-group">
        <label class="label">这个地点的称谓条目</label>
        <div>
          <div v-for="(row, i) in rows" :key="row.key" class="place-title-row">
            <input v-model="row.name" class="input pt-name" placeholder="称谓" title="称谓，如 爷爷" aria-label="称谓" />
            <select v-model="row.gender" class="input pt-gender" aria-label="性别">
              <option value="">性别</option>
              <option value="m">男</option>
              <option value="f">女</option>
            </select>
            <input v-model="row.age" class="input pt-age" type="number" min="0" max="150" step="1" placeholder="年龄" aria-label="年龄" />
            <button type="button" class="btn-remove" aria-label="删除该称谓条目" @click="removeRow(i)">×</button>
            <details v-if="row.id" class="pt-kin-wrap">
              <summary>推算出的称谓与互称</summary>
              <div class="pt-kin kin-box">
                <div v-if="kinFor(row)" class="kin-main">
                  <template v-if="row.id === rootId">这是「我」——称谓推算的起点（固定为档案第一人）</template>
                  <template v-else>
                    <span class="kin-badge">{{ kinFor(row).selfLabel }}</span>
                    <template v-if="kinFor(row).iCall">
                      <div class="kin-mutual-title">称谓换算</div>
                      <div class="kin-mutual-row"><span class="kin-who">我 → {{ kinFor(row).he }}</span><span class="kin-val">{{ kinFor(row).iCall }}</span></div>
                      <div class="kin-mutual-row"><span class="kin-who">{{ kinFor(row).he }} → 我</span><span class="kin-val">{{ kinFor(row).theyCall || '—' }}</span></div>
                      <div v-if="kinFor(row).genDiff" class="kin-gen">
                        辈分：{{ kinFor(row).genDiff < 0 ? kinFor(row).he + '高我 ' + (-kinFor(row).genDiff) + ' 辈' : kinFor(row).he + '低我 ' + kinFor(row).genDiff + ' 辈' }}
                      </div>
                      <div v-if="kinFor(row).warn" class="kin-mutual-note">{{ kinFor(row).warn }}</div>
                    </template>
                    <div v-else class="kin-none">没有到「我」的称呼链，先补一条关系</div>
                  </template>
                </div>
              </div>
            </details>
          </div>
        </div>
        <button type="button" class="btn-add-title" @click="addRow()">+ 添加称谓条目</button>
        <div class="label-tip">一个条目 = 一个称谓：称谓条目就是这个地点里的人（如 爷爷 / 奶奶 / 爸 / 妈）；称谓、性别、年龄在同一行填写；行下方可展开推算出的称谓与互称。「我」已内置，无需录入，也不归属任何地点</div>
      </div>

      <div class="modal-buttons">
        <button type="button" class="btn-cancel" @click="$emit('close')">取消</button>
        <button v-if="editing" type="button" class="btn-delete" @click="$emit('delete', placeId)">删除地点</button>
        <button type="button" class="btn-confirm" @click="confirm">确定</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import {
  computeKinship, effectiveRootId, findPerson, peopleAt, store, toast,
} from '../workspace/store'

const props = defineProps({
  open: { type: Boolean, default: false },
  placeId: { type: String, default: null },
  lat: { type: Number, default: null },
  lng: { type: Number, default: null },
  startBlank: { type: Boolean, default: false },
  initial: { type: Object, default: null },
})

const emit = defineEmits(['close', 'confirm', 'delete'])

const name = ref('')
const note = ref('')
const rows = ref([])
const editing = ref(false)
let seq = 0

const kinship = computed(() => computeKinship())
const rootId = computed(() => effectiveRootId())

function blankRow() {
  seq++
  return { key: 'row_' + seq, id: null, name: '', gender: '', age: '' }
}

function rowsFromPeople(list) {
  return list.map((p) => {
    seq++
    return { key: 'row_' + seq, id: p.id, name: p.name, gender: p.gender || '', age: p.age == null ? '' : String(p.age) }
  })
}

function load() {
  if (!props.open) return
  const pl = props.placeId ? Places.findPlace(store.data, props.placeId) : null
  editing.value = !!pl
  name.value = pl ? pl.name : (props.initial && props.initial.name) || ''
  note.value = pl ? (pl.note || '') : (props.initial && props.initial.note) || ''
  if (pl) {
    rows.value = rowsFromPeople(peopleAt(pl.id))
  } else if (props.initial && Array.isArray(props.initial.entries)) {
    seq++
    rows.value = props.initial.entries.filter((e) => e && e.name).map((e) => {
      seq++
      return { key: 'row_' + seq, id: null, name: e.name, gender: e.gender || '', age: e.age == null ? '' : String(e.age) }
    })
  } else {
    rows.value = []
  }
  if (!rows.value.length) rows.value.push(blankRow())
  if (props.startBlank) rows.value.push(blankRow())
}

watch(() => [props.open, props.placeId, props.startBlank], load, { immediate: true })

function addRow() {
  rows.value.push(blankRow())
}

function removeRow(i) {
  rows.value.splice(i, 1)
  if (!rows.value.length) rows.value.push(blankRow())
}

function kinFor(row) {
  if (!row.id) return null
  const k = kinship.value
  const lab = k && k.labels[row.id] ? k.labels[row.id] : null
  let m = null
  try {
    if (rootId.value && row.id !== rootId.value) {
      m = Kinship.mutual(rootId.value, row.id, store.data.persons, store.data.relations)
    }
  } catch (e) { m = null }
  const person = findPerson(row.id)
  const me = rootId.value ? findPerson(rootId.value) : null
  let warn = ''
  if (m && m.genDiff && me && person && typeof me.age === 'number' && typeof person.age === 'number') {
    const gap = Math.abs(me.age - person.age)
    if (gap <= 10) {
      const he = person.gender === 'f' ? '她' : '他'
      const verdict = m.genDiff < 0
        ? '我年纪' + (me.age <= person.age ? '更大' : '相仿') + '也照样叫' + he + '「' + (m.iCall ? m.iCall.label : '') + '」'
        : he + '年纪' + (person.age <= me.age ? '更大' : '相仿') + '也要叫我「' + (m.theyCall ? m.theyCall.label : '') + '」'
      warn = '⚠ 同年龄段不同辈：差 ' + gap + ' 岁但差 ' + Math.abs(m.genDiff) + ' 辈。称呼以辈分为准——' + verdict
    }
  }
  return {
    selfLabel: lab ? lab.label : (person ? person.name : ''),
    he: person && person.gender === 'f' ? '她' : '他',
    iCall: m && m.iCall ? m.iCall.label : '',
    theyCall: m && m.theyCall ? m.theyCall.label : '',
    genDiff: m ? m.genDiff : null,
    warn: warn,
  }
}

function confirm() {
  const n = name.value.trim()
  if (!n) { toast('请输入地点名'); return }
  const entries = rows.value.map((r) => {
    const nm = (r.name || '').trim()
    if (!nm) return null
    return { name: nm, gender: r.gender || '', age: Places.normAge(r.age) }
  }).filter(Boolean)
  emit('confirm', {
    name: n,
    note: note.value.trim(),
    entries,
    lat: props.lat,
    lng: props.lng,
  })
}
</script>