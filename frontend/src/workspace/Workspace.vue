<template>
  <div class="container">
    <div id="map" ref="mapEl"></div>

    <div class="demo-banner" :class="{ show: store.isDemo }">
      <span>当前为演示数据</span>
      <button type="button" @click="clearDemoData">清空，开始记录自己的数据</button>
    </div>

    <div class="readonly-banner" :class="{ show: !store.canEdit }">
      <span>只读分享：你可以查看，不能修改</span>
    </div>

    <div class="draw-hint" :class="{ show: mapState.drawActive }">
      <span>点击地图加顶点（≥3 个），双击或按钮闭合。建议跨度 ≤20km，相邻较远的居住地请分开建区</span>
      <span class="draw-span" :class="{ over: mapState.drawOver }">{{ mapState.drawSpan }}</span>
      <button type="button" @click="undoVertex">撤销</button>
      <button type="button" @click="finishDraw">闭合命名</button>
      <button type="button" class="hint-cancel" @click="cancelDrawFlow">取消</button>
    </div>

    <button v-if="mapState.previewOutside" type="button" class="preview-chip" @click="backToRegion">
      正在预览当前区域外 · 点击返回「{{ mapState.regionName }}」
    </button>

    <button type="button" class="menu-btn" aria-label="打开/关闭侧栏" @click="sidebarOpen = !sidebarOpen">☰</button>
    <button type="button" class="location-btn" aria-label="定位到我的位置" @click="locateMe">⌖</button>

    <SearchPanel @jump="jumpToPerson" />

    <div class="sidebar-mask" :class="{ show: sidebarOpen }" aria-hidden="true" @click="sidebarOpen = false"></div>

    <Sidebar
      ref="sidebarRef"
      :open="sidebarOpen"
      :archive="store.archive"
      :save-status="store.saveStatus"
      :regions="regions"
      :active-region-id="store.data ? store.data.activeRegionId : null"
      :user="session.user"
      @close="sidebarOpen = false"
      @switch-archive="switchArchive"
      @archive-settings="openArchiveSettings"
      @share="requestShare"
      @logout="doLogout"
      @add-place="requestAddPlace"
      @graph="openGraph"
      @data-panel="dataPanelOpen = true"
      @import="triggerImport"
      @export="exportData"
      @clear-all="clearAllData"
      @switch-region="switchRegion"
      @delete-region="deleteRegion"
      @draw="startDraw"
      @offline="openOffline"
      @fly="flyToResult"
    />

    <PlaceDialog
      :open="placeDlg.open"
      :place-id="placeDlg.placeId"
      :lat="placeDlg.lat"
      :lng="placeDlg.lng"
      :initial="placeDlg.initial"
      @close="closePlaceDialog"
      @confirm="confirmPlace"
      @delete="deletePlace"
    />

    <RelationDialog
      :open="relDlg.open"
      :index="relDlg.index"
      :from-id="relDlg.fromId"
      :place-id="relDlg.placeId"
      @close="closeRelation"
      @saved="relationSaved"
    />

    <div
      v-if="ctx.show"
      class="context-menu show"
      :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }"
    >
      <button type="button" class="context-menu-item" @click="ctxEdit">编辑</button>
      <button type="button" class="context-menu-item delete" @click="ctxDelete">删除</button>
    </div>

    <InfoCard
      :place-id="store.openPlaceId"
      @close="closeCard"
      @edit="editOpenedPlace"
      @delete-person="deletePerson"
      @add-relation="openRelation(null)"
      @edit-relation="(idx) => openRelation(idx)"
      @delete-relation="deleteRelation"
      @jump="jumpToPerson"
      @graph="openGraph"
    />

    <GraphPanel
      v-if="graphOpen"
      @close="graphOpen = false"
      @autofill="autoFillRelations"
      @node="onGraphNode"
    />

    <DataPanel
      v-if="dataPanelOpen"
      :open="dataPanelOpen"
      @close="dataPanelOpen = false"
      @locate-place="panelLocatePlace"
      @edit-place="panelEditPlace"
      @delete-place="panelDeletePlace"
      @jump="panelJump"
      @delete-person="panelDeletePerson"
      @edit-relation="panelEditRelation"
      @delete-relation="panelDeleteRelation"
    />

    <DialogHost />
    <KeySettings v-if="store.keySettings.open" />
    <OfflineDialog v-if="offlinePlanData" :plan="offlinePlanData" @close="offlinePlanData = null" />
    <Toast />

    <input ref="importEl" type="file" accept=".json,application/json" style="display: none" @change="onImportChange" />
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { session } from '../api'
import Sidebar from '../components/Sidebar.vue'
import SearchPanel from '../components/SearchPanel.vue'
import PlaceDialog from '../components/PlaceDialog.vue'
import RelationDialog from '../components/RelationDialog.vue'
import InfoCard from '../components/InfoCard.vue'
import GraphPanel from '../components/GraphPanel.vue'
import DataPanel from '../components/DataPanel.vue'
import DialogHost from '../components/DialogHost.vue'
import KeySettings from '../components/KeySettings.vue'
import OfflineDialog from '../components/OfflineDialog.vue'
import Toast from '../components/Toast.vue'
import {
  store, toast, showDialog, canEditNow, findPlace, findPerson, peopleAt,
  saveData, flushSave, markUserModified, clearDemo, clearAll, exportData, importFile,
  hasPendingSave, pendingSavePromise, effectiveRootId, EGO_ID, updateWsMeta,
} from '../workspace/store'
import * as mapApi from '../workspace/map'
import { mapState } from '../workspace/map'

const emit = defineEmits(['open-archives', 'open-share', 'logout'])

const mapEl = ref(null)
const sidebarRef = ref(null)
const importEl = ref(null)
const sidebarOpen = ref(false)
const graphOpen = ref(false)
const dataPanelOpen = ref(false)
const offlinePlanData = ref(null)
const ctx = reactive({ show: false, x: 0, y: 0, id: null })
const placeDlg = reactive({ open: false, placeId: null, lat: null, lng: null, initial: null })
const relDlg = reactive({ open: false, index: null, fromId: null, placeId: null })
let pendingDraft = null

const regions = computed(() => (store.data ? store.data.regions : []))

/* ===== 地图初始化 ===== */

const handlers = {
  getData: () => store.data,
  onPlaceRequest: (latlng) => openPlaceDialog(null, latlng),
  onPlaceClick: (id) => openCard(id),
  onPlaceContext: (ev, id) => showCtx(ev, id),
  onRegionVertices: (verts) => askRegionName(verts),
  onSwitchRegion: (id) => switchRegion(id, { silent: true }),
  onResize: () => {},
  toast,
}

onMounted(() => {
  store.selectedId = null
  store.openPlaceId = null
  store.previewOutside = false
  document.body.classList.toggle('readonly', !store.canEdit)
  mapApi.initMap(mapEl.value, handlers)
  mapApi.renderAll(store.data, { fit: false })
  mapApi.fitActiveRegion(store.data)
  mapApi.activate()
  nextTick(() => mapApi.invalidate())
  if (store.pendingFly) {
    const target = store.pendingFly
    store.pendingFly = null
    flyToResult(target)
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  document.addEventListener('click', onDocClick)
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  document.removeEventListener('click', onDocClick)
  document.body.classList.remove('readonly')
  flushSave()
  mapApi.destroyMap()
})

watch(() => store.canEdit, (v) => {
  document.body.classList.toggle('readonly', !v)
})

// 选中的地点在地图上高亮，便于确认当前编辑的是哪一个
watch(() => store.selectedId, (id) => mapApi.setSelectedPlace(id))

function onBeforeUnload(e) {
  if (hasPendingSave()) {
    flushSave()
    e.preventDefault()
    e.returnValue = ''
  }
}

function onDocClick(e) {
  if (ctx.show && !(e.target.closest && e.target.closest('.context-menu'))) ctx.show = false
}

/* ===== 档案 / 账号 ===== */

function switchArchive() {
  pendingSavePromise().then(() => emit('open-archives'))
}

function doLogout() {
  pendingSavePromise().then(() => emit('logout'))
}

function openArchiveSettings() {
  if (!store.archive) return
  const emojis = ['🏡', '👨‍👩‍👧', '🌳', '🏠', '👨‍👦', '🌸']
  showDialog({
    title: '档案设置',
    message: '修改当前档案的名称和图标。',
    input: { value: store.archive.name || '', placeholder: '档案名', maxlength: 20, label: '名称' },
    select: {
      value: store.archive.emoji || emojis[0],
      options: emojis.map((e) => ({ value: e, label: e })),
      label: '图标',
    },
    buttons: [
      { label: '取消', cls: 'btn-cancel' },
      {
        label: '保存',
        cls: 'btn-confirm',
        onClick: (v) => {
          const name = (v.input || '').trim() || '我的档案'
          updateWsMeta({ name, emoji: v.select || emojis[0] })
          toast('档案信息已保存')
        },
      },
    ],
  })
}

function requestShare() {
  if (store.isOwner) {
    emit('open-share')
    return
  }
  showDialog({
    title: '分享与成员',
    message: '这个档案由所有者分享给你，当前权限：' + (store.canEdit ? '可编辑' : '只读') + '。\n如果你想回到档案列表，可以点下面的按钮。',
    buttons: [
      { label: '切换档案', cls: 'btn-confirm', onClick: () => switchArchive() },
      { label: '关闭', cls: 'btn-cancel' },
    ],
  })
}

/* ===== 区域 ===== */

function switchRegion(id, opts) {
  if (!store.data) return
  const r = store.data.regions.filter((x) => x.id === id)[0]
  if (!r) return
  store.data.activeRegionId = id
  saveData()
  // 选中的地点不在新区域时收起信息卡，避免高亮与视野对不上
  if (store.selectedId) {
    const sel = findPlace(store.selectedId)
    if (!sel || sel.regionId !== id) closeCard()
  }
  mapApi.renderRegions(store.data)
  mapApi.fitRegion(r)
  sidebarOpen.value = false
  if (!(opts && opts.silent)) toast('已切换到「' + r.name + '」')
}

function deleteRegion(id) {
  if (!canEditNow()) return
  const r = store.data.regions.filter((x) => x.id === id)[0]
  if (!r) return
  const isLast = store.data.regions.length === 1
  if (!confirm(isLast
    ? '删除区域「' + r.name + '」？这是最后一个区域：删除后地图上不再显示区域框，人物仍保留在档案里，随时可以重新框选。'
    : '删除区域「' + r.name + '」？区域内的人物将归入其他区域。')) return
  store.data.regions = store.data.regions.filter((x) => x.id !== id)
  const newActive = store.data.activeRegionId === id
    ? (store.data.regions[0] ? store.data.regions[0].id : null)
    : store.data.activeRegionId
  // regionId 挂在地点上；把被删区域的地点归入新区域
  const selectedInRegion = store.selectedId
    ? (() => { const sel = findPlace(store.selectedId); return !!(sel && sel.regionId === id) })()
    : false
  store.data.places.forEach((pl) => {
    if (pl.regionId === id) pl.regionId = newActive
  })
  if (selectedInRegion) closeCard()
  store.data.activeRegionId = newActive
  store.data.regionsCleared = store.data.regions.length === 0
  saveData()
  mapApi.renderRegions(store.data)
  mapApi.renderAll(store.data, { fit: false })
  mapApi.fitActiveRegion(store.data)
  toast(isLast ? '已删除区域（地图上已无区域框）' : '已删除区域')
}

function startDraw() {
  if (!canEditNow()) return
  if (mapState.drawActive) return
  if (mapState.addMode) mapApi.startAddPlace()
  sidebarOpen.value = false
  mapApi.startDraw()
  toast('点击地图添加顶点，双击闭合（≥3 个顶点）', 3000)
}

function undoVertex() {
  mapApi.undoVertex()
}

function finishDraw() {
  mapApi.finishDraw()
}

function askRegionName(verts) {
  showDialog({
    title: '区域命名',
    input: { value: '', placeholder: '如：老家、岳父家', maxlength: 20 },
    buttons: [
      { label: '取消', cls: 'btn-cancel', onClick: () => cancelDrawFlow() },
      {
        label: '创建',
        cls: 'btn-confirm',
        onClick: (v) => {
          const name = (v.input || '').trim() || '未命名区域'
          createRegion(name, verts)
        },
      },
    ],
  })
  setTimeout(() => {
    const el = document.querySelector('.dialog.show input')
    if (el) el.focus()
  }, 60)
}

function createRegion(name, verts) {
  mapApi.cleanupDraw()
  const region = { id: KinGeo.newRegionId(), name, polygon: verts }
  store.data.regions.push(region)
  store.data.activeRegionId = region.id
  store.data.regionsCleared = false
  saveData()
  mapApi.renderRegions(store.data)
  mapApi.fitRegion(region)
  toast('已创建区域「' + name + '」')
  if (pendingDraft) {
    const pd = pendingDraft
    pendingDraft = null
    savePlaceDraft(pd, region.id)
  }
}

function cancelDrawFlow() {
  mapApi.cleanupDraw()
  if (pendingDraft) {
    const pd = pendingDraft
    pendingDraft = null
    openPlaceDialog(null, { lat: pd.lat, lng: pd.lng }, { initial: pd })
  }
}

function backToRegion() {
  mapApi.backToRegion(store.data)
}

/* ===== 地点 ===== */

function openPlaceDialog(placeId, latlng, opts) {
  if (!canEditNow()) return
  relDlg.open = false
  if (placeId) store.selectedId = placeId
  placeDlg.placeId = placeId || null
  placeDlg.lat = latlng ? latlng.lat : null
  placeDlg.lng = latlng ? latlng.lng : null
  placeDlg.initial = (opts && opts.initial) || null
  placeDlg.open = true
}

function closePlaceDialog() {
  placeDlg.open = false
  placeDlg.placeId = null
  placeDlg.lat = null
  placeDlg.lng = null
  placeDlg.initial = null
  if (!store.openPlaceId) store.selectedId = null
}

function confirmPlace(payload) {
  if (!canEditNow()) return
  if (placeDlg.placeId) {
    const pl = findPlace(placeDlg.placeId)
    if (!pl) { closePlaceDialog(); return }
    pl.name = payload.name
    pl.note = payload.note
    syncPlaceEntries(pl.id, payload.entries)
    if (Places.splitCombinedNames(store.data)) markUserModified()
    saveData()
    mapApi.renderAll(store.data, { fit: false })
    markUserModified()
    closePlaceDialog()
    openCard(pl.id)
    toast('已保存 ' + payload.name)
    return
  }

  if (payload.lat == null || payload.lng == null) { toast('请先在地图上选点'); return }
  const draft = {
    name: payload.name,
    note: payload.note,
    lat: payload.lat,
    lng: payload.lng,
    entries: payload.entries,
  }

  if (!store.data.regions.length) {
    pendingDraft = draft
    closePlaceDialog()
    startDraw()
    toast('先划定区域，地点随后归入', 3000)
    return
  }

  const active = mapApi.activeRegion(store.data)
  if (active && KinGeo.pointInPolygon([draft.lat, draft.lng], active.polygon)) {
    savePlaceDraft(draft, active.id)
    return
  }
  handleOutOfRegion(draft, active)
}

function handleOutOfRegion(draft, active) {
  const others = store.data.regions.filter((r) => active && r.id !== active.id)
  const buttons = []
  if (active) {
    buttons.push({
      label: '拓展「' + active.name + '」范围',
      cls: 'btn-confirm',
      onClick: () => {
        const poly = KinGeo.convexHull(active.polygon.concat([[draft.lat, draft.lng]]))
        active.polygon = KinGeo.padPolygon(poly, 1.03, 0.0003)
        saveData()
        mapApi.renderRegions(store.data)
        savePlaceDraft(draft, active.id)
        toast('已拓展区域范围')
      },
    })
  }
  if (others.length) {
    buttons.push({
      label: '归入所选区域',
      onClick: (v) => {
        savePlaceDraft(draft, v.select || others[0].id)
      },
    })
  }
  buttons.push({ label: '取消', cls: 'btn-cancel' })
  showDialog({
    title: '落点超出区域',
    message: '落点在区域「' + (active ? active.name : '') + '」范围之外。\n怎么处理？',
    select: others.length
      ? { value: others[0].id, options: others.map((r) => ({ value: r.id, label: r.name })) }
      : null,
    buttons,
  })
}

function savePlaceDraft(draft, regionId) {
  const pl = Places.addPlace(store.data, {
    name: draft.name,
    note: draft.note,
    lat: draft.lat,
    lng: draft.lng,
    regionId,
  })
  ;(draft.entries || []).forEach((e) => {
    Places.addPerson(store.data, { name: e.name, gender: e.gender, age: e.age, placeId: pl.id, titles: [] })
  })
  Places.splitCombinedNames(store.data)
  saveData()
  mapApi.renderAll(store.data, { fit: false })
  markUserModified()
  closePlaceDialog()
  openCard(pl.id)
  toast('已添加地点 ' + pl.name)
}

function syncPlaceEntries(placeId, entries) {
  const existing = Places.peopleAt(store.data, placeId)
  const byId = new Map(existing.map((p) => [p.id, p]))
  const byName = new Map()
  existing.forEach((p) => { if (!byName.has(p.name)) byName.set(p.name, p) })
  const kept = new Set()

  entries.forEach((e) => {
    let p = null
    // 已有条目按 id 原地更新：改名不会丢关系
    if (e.id && byId.has(e.id) && !kept.has(e.id)) {
      p = byId.get(e.id)
    } else if (!e.id && byName.has(e.name) && !kept.has(byName.get(e.name).id)) {
      // 新行但名字与现有条目相同：复用，保持旧行为
      p = byName.get(e.name)
    }
    if (!p) {
      Places.addPerson(store.data, { name: e.name, gender: e.gender, age: e.age, placeId, titles: [] })
      return
    }
    p.name = e.name
    p.gender = e.gender
    p.age = e.age
    kept.add(p.id)
  })

  existing.forEach((p) => {
    if (!kept.has(p.id)) Places.removePerson(store.data, p.id)
  })
  Places.splitCombinedNames(store.data)
}

function deletePlace(id) {
  if (!canEditNow()) return
  const pl = findPlace(id)
  if (!pl) { closePlaceDialog(); return }
  const n = Places.peopleCount(store.data, id)
  if (!confirm('删除地点「' + pl.name + '」？' + (n ? '其下的 ' + n + ' 个人物和相关关系也会一并删除。' : ''))) return
  Places.removePlace(store.data, id)
  saveData()
  mapApi.renderAll(store.data, { fit: false })
  markUserModified()
  closePlaceDialog()
  closeCard()
  toast('已删除 ' + pl.name)
}

function requestAddPlace() {
  if (!canEditNow()) return
  if (!store.data.regions.length) {
    showDialog({
      title: '先建一个区域',
      message: '先加一块区域：搜索地名，或在地图上框选。标注的地点都归入区域管理。',
      buttons: [
        { label: '取消', cls: 'btn-cancel' },
        {
          label: '搜索地名',
          onClick: () => {
            sidebarOpen.value = true
            nextTick(() => sidebarRef.value && sidebarRef.value.focusPlaceSearch())
          },
        },
        { label: '地图框选', cls: 'btn-confirm', onClick: () => startDraw() },
      ],
    })
    return
  }
  sidebarOpen.value = false
  const on = mapApi.startAddPlace()
  toast(on ? '点击地图空白处标注地点（可先在侧栏搜索点「定位」跳过去）' : '已退出放置模式', 3500)
}

function openCard(id) {
  if (!store.data) return
  const pl = findPlace(id)
  if (!pl) return
  sidebarOpen.value = false
  store.selectedId = id
  store.openPlaceId = id
}

function closeCard() {
  store.openPlaceId = null
  store.selectedId = null
}

function editOpenedPlace() {
  if (store.openPlaceId) openPlaceDialog(store.openPlaceId)
}

function deletePerson(id) {
  if (!canEditNow()) return
  if (id === EGO_ID) { toast('「我」是内置项，不能删除'); return }
  const p = findPerson(id)
  if (!p) return
  const placeId = p.placeId
  if (!confirm('删除「' + p.name + '」及其全部关系？')) return
  Places.removePerson(store.data, id)
  saveData()
  mapApi.renderAll(store.data, { fit: false })
  markUserModified()
  if (placeId) openCard(placeId)
  toast('已删除 ' + p.name)
}

function jumpToPerson(id) {
  const p = findPerson(id)
  if (!p) { toast('该人物不存在'); return }
  const pl = focusPlace(p.placeId)
  if (!pl) { toast('该人物没有所属地点'); return }
  toast('定位到「' + pl.name + '」的 ' + p.name, 2000)
}

// 定位到地点：必要时先切到它所属的区域，再打开信息卡并高亮标记
function focusPlace(placeId) {
  const pl = findPlace(placeId)
  if (!pl || !store.data) return null
  const belongs = pl.regionId && store.data.regions.some((r) => r.id === pl.regionId)
  if (belongs && store.data.activeRegionId !== pl.regionId) {
    switchRegion(pl.regionId, { silent: true })
  }
  openCard(pl.id)
  mapApi.flyToPlace(pl)
  return pl
}

/* ===== 关系 ===== */

function openRelation(index, fromId) {
  if (!canEditNow()) return
  placeDlg.open = false
  const focus = fromId ? findPerson(fromId) : null
  relDlg.index = Number.isInteger(index) ? index : null
  relDlg.fromId = fromId || null
  relDlg.placeId = focus ? focus.placeId : (store.selectedId || null)
  relDlg.open = true
}

function closeRelation() {
  relDlg.open = false
  relDlg.index = null
  relDlg.fromId = null
}

function relationSaved() {
  saveData()
  mapApi.renderAll(store.data, { fit: false })
  markUserModified()
  relDlg.open = false
}

function deleteRelation(index) {
  if (!canEditNow()) return
  const r = store.data.relations[index]
  if (!r) return
  const pn = (id) => (findPerson(id) ? findPerson(id).name : '?')
  if (!confirm('删除关系：' + pn(r.from) + ' 是 ' + pn(r.to) + ' 的 ' + r.type + '？')) return
  store.data.relations.splice(index, 1)
  saveData()
  mapApi.renderAll(store.data, { fit: false })
}

/* ===== 数据一览 ===== */

function panelLocatePlace(id) {
  if (!findPlace(id)) return
  dataPanelOpen.value = false
  focusPlace(id)
}

function panelEditPlace(id) {
  dataPanelOpen.value = false
  openPlaceDialog(id)
}

function panelDeletePlace(id) {
  dataPanelOpen.value = false
  deletePlace(id)
}

function panelJump(id) {
  dataPanelOpen.value = false
  jumpToPerson(id)
}

function panelDeletePerson(id) {
  dataPanelOpen.value = false
  deletePerson(id)
}

function panelEditRelation(idx) {
  dataPanelOpen.value = false
  openRelation(idx)
}

function panelDeleteRelation(idx) {
  dataPanelOpen.value = false
  deleteRelation(idx)
}

/* ===== 关系图 ===== */

function openGraph() {
  sidebarOpen.value = false
  graphOpen.value = true
}

function autoFillRelations() {
  if (!canEditNow()) return
  if (!store.data || !store.data.persons.length) { toast('还没有人物数据'); return }
  const rootId = effectiveRootId()
  if (!rootId) { toast('还没有人物数据'); return }
  const adds = Kinship.buildRelations(store.data.persons, store.data.relations, rootId)
  if (!adds.length) { toast('同地点的关系已经补齐，没有可补的了'); return }
  adds.forEach((r) => { store.data.relations.push(r) })
  saveData()
  markUserModified()
  mapApi.renderAll(store.data, { fit: false })
  toast('已补齐 ' + adds.length + ' 条关系')
}

function onGraphNode(id, node) {
  graphOpen.value = false
  if (!node || !node.isRoot) jumpToPerson(id)
  openRelation(null, id)
}

/* ===== 离线图 / 导入导出 / 清理 ===== */

function openOffline() {
  if (!store.data) return
  const plan = mapApi.offlinePlan(store.data)
  if (!plan) { toast('先划定一个区域，再缓存离线图'); return }
  offlinePlanData.value = plan
}

function triggerImport() {
  if (!canEditNow()) return
  if (importEl.value) importEl.value.click()
}

function onImportChange(e) {
  const file = e.target.files && e.target.files[0]
  e.target.value = ''
  importFile(file).then((d) => {
    if (!d) return
    store.openPlaceId = null
    store.selectedId = null
    mapApi.renderRegions(store.data)
    mapApi.renderAll(store.data, { fit: false })
    mapApi.fitActiveRegion(store.data)
  })
}

function clearAllData() {
  if (clearAll()) {
    mapApi.renderRegions(store.data)
    mapApi.renderAll(store.data, { fit: false })
    mapApi.fitActiveRegion(store.data)
    closeCard()
  }
}

function clearDemoData() {
  clearDemo()
  store.openPlaceId = null
  store.selectedId = null
  mapApi.renderAll(store.data, { fit: false })
  mapApi.fitActiveRegion(store.data)
}

function flyToResult(r) {
  const res = mapApi.flyToResult(r)
  if (res.outside) {
    toast('已定位到区域外（不会建区）。要在这里建区：用「地图上框选新区域」', 4500)
  }
}

function locateMe() {
  mapApi.locateMe()
}

/* ===== 右键菜单 / 空白称谓 ===== */

function showCtx(ev, id) {
  if (ev.preventDefault) ev.preventDefault()
  if (!store.canEdit) {
    toast('只读分享：你没有修改权限')
    return
  }
  store.selectedId = id
  ctx.show = true
  ctx.id = id
  ctx.x = Math.min(ev.clientX, window.innerWidth - 140)
  ctx.y = Math.min(ev.clientY, window.innerHeight - 90)
}

function ctxEdit() {
  ctx.show = false
  if (!canEditNow()) return
  openPlaceDialog(ctx.id)
}

function ctxDelete() {
  ctx.show = false
  if (!canEditNow()) return
  const pl = findPlace(ctx.id)
  if (!pl) return
  const n = Places.peopleCount(store.data, pl.id)
  if (!confirm('删除地点「' + pl.name + '」？' + (n ? '其下的 ' + n + ' 个人物和相关关系也会一并删除。' : ''))) return
  Places.removePlace(store.data, pl.id)
  saveData()
  mapApi.renderAll(store.data, { fit: false })
  closeCard()
  toast('已删除 ' + pl.name)
}
</script>