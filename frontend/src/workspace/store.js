// 工作区数据层：档案加载、规范化、自动保存、演示数据、导入导出、对话框/提示。
import { reactive } from 'vue'
import { api } from '../api'

export const EGO_ID = '__self__'
const DEMO_FLAG = 'kinmap_demo_done'
const demoKey = (id) => 'kinmap_demo_' + id

export const store = reactive({
  archive: null,
  data: null,
  isDemo: false,
  canEdit: true,
  isOwner: true,
  version: 0,
  saveStatus: '',
  saveBlocked: false,
  dirty: false,
  saving: false,
  selectedId: null,
  openPlaceId: null,
  previewOutside: false,
  toast: { text: '', show: false },
  dialog: null,
  keySettings: { open: false, msg: '' },
  pendingFly: null,
})

let saveTimer = null
let savePromise = null
let toastTimer = null

/* ===== 提示 / 对话框 ===== */

export function toast(msg, ms) {
  store.toast.text = msg
  store.toast.show = true
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { store.toast.show = false }, ms || 2200)
}

export function showDialog(opts) {
  store.dialog = {
    title: opts.title || '',
    message: opts.message || '',
    input: opts.input || null,
    select: opts.select || null,
    buttons: opts.buttons || [{ label: '关闭', cls: 'btn-cancel' }],
  }
}

export function hideDialog() {
  store.dialog = null
}

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/* ===== 查询 ===== */

export function findPlace(id) {
  return store.data ? Places.findPlace(store.data, id) : null
}

export function findPerson(id) {
  return store.data ? Places.findPerson(store.data, id) : null
}

export function peopleAt(placeId) {
  return store.data ? Places.peopleAt(store.data, placeId) : []
}

export function effectiveRootId() {
  return store.data ? Places.effectiveRootId(store.data) : null
}

export function computeKinship() {
  const rootId = effectiveRootId()
  if (!store.data || !rootId || !store.data.persons.length) return null
  try {
    return Kinship.compute(rootId, store.data.persons, store.data.relations)
  } catch (e) {
    return null
  }
}

export function personName(id) {
  const p = findPerson(id)
  return p ? p.name : '?'
}

export function canEditNow() {
  if (store.canEdit) return true
  toast('只读分享：你没有修改权限')
  return false
}

/* ===== 数据初始化 ===== */

function makeEgo(gender) {
  return {
    id: EGO_ID,
    name: '我',
    gender: gender || '',
    age: null,
    titles: [],
    placeId: null,
    isEgo: true,
  }
}

export function freshArchive() {
  return {
    version: Places.SCHEMA_VERSION,
    regions: [],
    activeRegionId: null,
    places: [],
    persons: [makeEgo()],
    relations: [],
  }
}

// 把旧档案里的「我」条目合并到内置「我」，并确保它永远排在第一位。
export function ensureEgo(d) {
  if (!d || !Array.isArray(d.persons)) return
  let ego = null
  let i
  for (i = 0; i < d.persons.length; i++) {
    const p = d.persons[i]
    if (p && (p.id === EGO_ID || p.name === '我')) { ego = p; break }
  }

  const remap = {}
  if (ego) {
    if (ego.id !== EGO_ID) remap[ego.id] = EGO_ID
    d.persons.forEach((p) => {
      if (p && p !== ego && (p.id === EGO_ID || p.name === '我')) remap[p.id] = EGO_ID
    })
  }

  if (ego) {
    d.persons = d.persons.filter((p) => p !== ego && !remap[p.id])
    ego.id = EGO_ID
    ego.name = '我'
    ego.placeId = null
    ego.isEgo = true
    d.persons.unshift(ego)
  } else {
    d.persons.unshift(makeEgo())
  }

  d.relations = (d.relations || []).map((r) => ({
    from: remap[r.from] || r.from,
    to: remap[r.to] || r.to,
    type: r.type,
  }))
  const seen = {}
  d.relations = d.relations.filter((r) => {
    const key = r.from + '|' + r.to + '|' + r.type
    if (seen[key]) return false
    seen[key] = true
    return true
  })
}

function synthRegion(persons) {
  const pts = persons.filter((p) => typeof p.lat === 'number' && typeof p.lng === 'number')
    .map((p) => [p.lat, p.lng])
  let poly
  if (pts.length >= 3) {
    poly = KinGeo.padPolygon(KinGeo.convexHull(pts), 1.15, 0.0008)
  } else if (pts.length) {
    poly = KinGeo.boxAround(pts, 0.005)
  } else {
    poly = KinGeo.boxAround([CONFIG.CENTER], 0.01)
  }
  return { id: KinGeo.newRegionId(), name: '默认区域', polygon: poly }
}

export function normalizeData(raw) {
  let d = Places.normalize(raw)
  if (!d) return null
  ensureEgo(d)

  if (!Array.isArray(d.regions)) d.regions = []
  d.regions = d.regions.filter((r) => r && r.id && Array.isArray(r.polygon) && r.polygon.length >= 3)
    .map((r) => ({
      id: String(r.id),
      name: typeof r.name === 'string' && r.name ? r.name : '未命名区域',
      polygon: r.polygon,
    }))
  if (!d.regions.length && d.places.length && d.regionsCleared !== true) {
    d.regions = [synthRegion(d.places)]
  }
  d.regionsCleared = d.regions.length === 0 && d.regionsCleared === true
  const rids = {}
  d.regions.forEach((r) => { rids[r.id] = true })
  const fallbackRid = d.activeRegionId && rids[d.activeRegionId] ? d.activeRegionId : (d.regions[0] ? d.regions[0].id : null)
  d.places.forEach((pl) => {
    if (!pl.regionId || !rids[pl.regionId]) pl.regionId = fallbackRid
  })
  d.activeRegionId = fallbackRid
  return d
}

export function demoData() {
  function pl(id, name, lat, lng) {
    return { id, name, note: '', lat, lng, regionId: 'r_demo' }
  }
  function p(id, name, gender, age, placeId) {
    return { id, name, gender, age, titles: [], placeId }
  }
  const places = [
    pl('pl_grand', '爷爷奶奶家', 31.0016, 111.0004),
    pl('pl_home', '我家', 31.0003, 111.0002),
    pl('pl_uncle', '伯父家', 31.0010, 110.9996),
    pl('pl_yi', '小姨家', 30.9995, 111.0015),
  ]
  const persons = [
    makeEgo(),
    p('d_gf', '爷爷', 'm', 78, 'pl_grand'),
    p('d_gm', '奶奶', 'f', 76, 'pl_grand'),
    p('d_fa', '爸', 'm', 50, 'pl_home'),
    p('d_mo', '妈', 'f', 48, 'pl_home'),
    p('d_bo', '伯父', 'm', 52, 'pl_uncle'),
    p('d_co', '堂哥', 'm', 27, 'pl_uncle'),
    p('d_yi', '小姨', 'f', 43, 'pl_yi'),
  ]
  return {
    version: Places.SCHEMA_VERSION,
    regions: [{
      id: 'r_demo',
      name: '演示区域',
      polygon: KinGeo.padPolygon(KinGeo.convexHull(places.map((x) => [x.lat, x.lng])), 1.1, 0.0005),
    }],
    activeRegionId: 'r_demo',
    places,
    persons,
    relations: [
      { from: 'd_gf', to: 'd_fa', type: '父亲' },
      { from: 'd_gm', to: 'd_fa', type: '母亲' },
      { from: 'd_fa', to: EGO_ID, type: '父亲' },
      { from: 'd_mo', to: EGO_ID, type: '母亲' },
      { from: 'd_bo', to: 'd_fa', type: '哥哥' },
      { from: 'd_co', to: 'd_bo', type: '儿子' },
      { from: 'd_yi', to: 'd_mo', type: '妹妹' },
    ],
  }
}

/* ===== 档案加载 ===== */

export async function openArchive(id, meta) {
  await pendingSavePromise()
  const res = await api('/api/archives/' + encodeURIComponent(id))
  store.version = res.version
  store.canEdit = !!res.can_edit
  store.isOwner = !!res.is_owner
  store.saveBlocked = false
  store.dirty = false
  store.saveStatus = store.canEdit ? 'saved' : 'readonly'
  clearTimeout(saveTimer)

  const ws = Object.assign({ id: res.id }, meta || {})
  ws.name = res.name || ws.name || '我的档案'
  ws.emoji = res.emoji || ws.emoji || '🏡'
  ws.can_edit = store.canEdit
  ws.is_owner = store.isOwner
  store.archive = ws

  let localDemo = false
  try { localDemo = localStorage.getItem(demoKey(id)) === '1' } catch (e) {}
  let demoFlag = null
  try { demoFlag = localStorage.getItem(DEMO_FLAG) } catch (e) {}
  if (!res.persons || !res.persons.length) {
    store.isDemo = store.canEdit && (localDemo || (CONFIG.DEMO_ON_EMPTY && !demoFlag))
    store.data = store.isDemo ? demoData() : freshArchive()
  } else {
    store.isDemo = localDemo
    store.data = normalizeData(res) || freshArchive()
  }

  const titlesBefore = store.data.titlesSplit
  const splitN = Places.splitHandFilledTitles(store.data)
  // 可能只是清空了旧 titles、没有新增条目：titlesSplit 变了也要保存
  if (splitN || store.data.titlesSplit !== titlesBefore) saveData()
  if (splitN) {
    toast('已把手填称谓拆成 ' + splitN + ' 个独立称谓条目（性别/年龄请在「编辑地点」补填）', 4500)
  }
  return store.data
}

/* ===== 自动保存（防抖 PUT + version 乐观锁） ===== */

export function archivePayload() {
  const d = store.data || freshArchive()
  return {
    version: store.version,
    activeRegionId: d.activeRegionId || null,
    regionsCleared: d.regionsCleared === true,
    titlesSplit: d.titlesSplit || 0,
    regions: d.regions || [],
    places: d.places || [],
    persons: d.persons || [],
    relations: d.relations || [],
  }
}

export function setSaveStatus(kind) {
  store.saveStatus = kind
}

export function saveData() {
  if (!store.data || !store.archive) return
  if (!store.canEdit) { setSaveStatus('readonly'); return }
  if (store.saveBlocked) return
  store.dirty = true
  setSaveStatus('saving')
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSave, 500)
}

export function flushSave() {
  if (!store.archive || store.saving || !store.dirty) return Promise.resolve()
  if (!store.canEdit) {
    store.dirty = false
    setSaveStatus('readonly')
    return Promise.resolve()
  }
  if (store.saveBlocked) return Promise.resolve()

  const archiveId = store.archive.id
  const body = archivePayload()
  store.dirty = false
  store.saving = true
  const req = api('/api/archives/' + encodeURIComponent(archiveId), {
    method: 'PUT',
    body,
  }).then((r) => {
    store.saving = false
    if (!store.archive || store.archive.id !== archiveId) return
    store.version = r.version
    if (store.dirty) return flushSave()
    setSaveStatus('saved')
  }).catch((e) => {
    store.saving = false
    if (!store.archive || store.archive.id !== archiveId) return
    if (e.status === 409) {
      store.saveBlocked = true
      store.dirty = false
      setSaveStatus('conflict')
      const cur = e.data && e.data.detail && e.data.detail.current_version
      showDialog({
        title: '数据已被其他人修改',
        message: '这个档案在你编辑期间被其他人保存过' +
          (cur != null ? '（服务器版本 ' + cur + '）' : '') +
          '。为避免覆盖对方的修改，自动保存已暂停。\n\n建议刷新页面加载最新数据；你在本页未保存的改动会丢失。',
        buttons: [
          { label: '刷新页面', cls: 'btn-confirm', onClick: () => location.reload() },
          { label: '留在此页（不再自动保存）', cls: 'btn-cancel' },
        ],
      })
    } else if (e.status === 401) {
      store.dirty = false
      setSaveStatus('error')
      showDialog({
        title: '登录已过期',
        message: '登录状态已失效，未保存的改动无法上传。请重新登录；如果需要保留当前改动，先「导出数据」再登录导入。',
        buttons: [
          { label: '重新登录', cls: 'btn-confirm', onClick: () => location.reload() },
          { label: '留在本页', cls: 'btn-cancel' },
        ],
      })
    } else {
      store.dirty = true
      setSaveStatus('error')
      toast('保存失败：' + e.message + '（5 秒后重试）', 4000)
      clearTimeout(saveTimer)
      saveTimer = setTimeout(flushSave, 5000)
    }
  })
  savePromise = req
  return req
}

export function hasPendingSave() {
  return !!(store.dirty && store.canEdit && !store.saveBlocked)
}

export function pendingSavePromise() {
  if (store.saving && savePromise) return savePromise
  if (store.dirty) return flushSave()
  return Promise.resolve()
}

/* ===== 档案信息 / 演示 ===== */

export function updateWsMeta(patch) {
  if (!store.archive) return
  const pid = store.archive.id
  if (Object.prototype.hasOwnProperty.call(patch, 'demo')) {
    store.isDemo = !!patch.demo
    try {
      if (patch.demo) localStorage.setItem(demoKey(pid), '1')
      else localStorage.removeItem(demoKey(pid))
    } catch (e) {}
  }
  const body = {}
  ;['name', 'emoji'].forEach((k) => {
    if (patch[k] != null) {
      body[k] = patch[k]
      store.archive[k] = patch[k]
    }
  })
  if (!Object.keys(body).length) return
  api('/api/archives/' + encodeURIComponent(pid), { method: 'PATCH', body }).catch((e) => {
    if (e.status !== 403) toast('档案信息保存失败：' + e.message)
  })
}

export function markUserModified() {
  if (!store.isDemo) return
  store.isDemo = false
  updateWsMeta({ demo: false })
}

export function clearDemo() {
  if (!canEditNow()) return
  if (!confirm('清空演示数据，开始记录你自己的家族？')) return
  store.data = freshArchive()
  store.isDemo = false
  try { localStorage.setItem(DEMO_FLAG, '1') } catch (e) {}
  updateWsMeta({ demo: false })
  saveData()
  toast('已清空，先「新建区域」再添加地点')
}

/* ===== 导入 / 导出 ===== */

export function exportData() {
  if (!store.data) return
  const payload = {
    // 导出格式版本（v3 数据格式）；内部模型版本是 Places.SCHEMA_VERSION，两者不同
    version: 3,
    regions: store.data.regions,
    activeRegionId: store.data.activeRegionId,
    regionsCleared: store.data.regionsCleared === true,
    places: store.data.places,
    persons: store.data.persons,
    relations: store.data.relations,
    titlesSplit: store.data.titlesSplit || 0,
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  const ts = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  a.download = 'family_data_' + ts + '.json'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => { URL.revokeObjectURL(a.href) }, 1000)
  toast('已导出 family_data_*.json')
}

export function importFile(file) {
  if (!canEditNow() || !file) return Promise.resolve(null)
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      let d
      try {
        d = normalizeData(JSON.parse(reader.result))
      } catch (e) {
        toast('文件不是有效的 JSON')
        return resolve(null)
      }
      if (!d) { toast('文件格式不正确'); return resolve(null) }
      if (!d.persons.length) { toast('文件中没有人物数据'); return resolve(null) }
      const n = store.data.places.length
      if (n && !confirm('导入将【覆盖】当前档案的全部数据（' + n + ' 个地点 / ' + store.data.persons.length + ' 个称谓条目）。\n确定覆盖吗？')) {
        return resolve(null)
      }
      store.data = d
      const splitN = Places.splitHandFilledTitles(d)
      saveData()
      markUserModified()
      const splitNote = splitN ? '；手填称谓另拆出 ' + splitN + ' 条' : ''
      if (d.migratedFrom) {
        toast('已导入：' + d.migratedFrom.places + ' 个地点 / ' + d.migratedFrom.people +
          ' 个称谓条目（按旧称谓重建）' + splitNote, 5000)
      } else {
        toast('导入成功：' + d.places.length + ' 个地点 / ' + d.persons.length + ' 个称谓条目' + splitNote)
      }
      resolve(d)
    }
    reader.onerror = () => { toast('读取文件失败'); resolve(null) }
    reader.readAsText(file, 'utf-8')
  })
}

export function clearAll() {
  if (!store.data) return false
  if (!canEditNow()) return false
  const d = store.data
  const counts = {
    regions: d.regions.length,
    places: d.places.length,
    persons: d.persons.length,
    relations: d.relations.length,
  }
  const total = counts.regions + counts.places + counts.persons + counts.relations
  if (!total) { toast('还没有添加任何数据'); return false }
  const parts = []
  if (counts.regions) parts.push(counts.regions + ' 个区域')
  if (counts.places) parts.push(counts.places + ' 个地点')
  if (counts.persons) parts.push(counts.persons + ' 个称谓条目')
  if (counts.relations) parts.push(counts.relations + ' 条关系')
  if (!confirm('清除当前档案的所有数据？\n\n将删除：' + parts.join('、') + '，以及「我」的起点。\n区域、地点、称谓条目、人物关系会全部清空，不可恢复；建议先「导出数据」备份。')) return false

  store.data = freshArchive()
  if (store.isDemo) {
    try { localStorage.setItem(DEMO_FLAG, '1') } catch (e) {}
  }
  store.isDemo = false
  updateWsMeta({ demo: false })
  store.selectedId = null
  store.openPlaceId = null
  saveData()
  toast('已清除全部添加的数据，可以重新开始记录')
  return true
}