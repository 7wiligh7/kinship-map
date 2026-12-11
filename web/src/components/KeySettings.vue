<template>
  <div class="dialog show" role="dialog" aria-modal="true">
    <div class="dialog-box">
      <div class="dialog-title">地名搜索源设置</div>
      <div class="dialog-body">
        <div class="dialog-note">
          国内搜村/镇名，填一个 key 即可（个人免费）。<br />
          <b>高德</b>（推荐，村镇 POI 覆盖最好）：console.amap.com → 创建应用 → 添加 Key → 服务平台选「Web服务」<br />
          <b>天地图</b>（官方）：console.tianditu.gov.cn → 创建应用 → 类型选「浏览器端」<br />
          key 只存本浏览器 localStorage，不上传。
        </div>
        <div class="form-group">
          <label class="label">高德 key（Web服务类型）</label>
          <input v-model="amap" class="input" maxlength="64" autocomplete="off" placeholder="留空 = 只用免 key 源（Photon / Esri）" />
        </div>
        <div class="form-group">
          <label class="label">天地图 tk（浏览器端类型）</label>
          <input v-model="tdt" class="input" maxlength="64" autocomplete="off" placeholder="留空 = 只用免 key 源（Photon / Esri）" />
        </div>
        <div v-if="msg" class="key-test-msg" v-html="msg"></div>
      </div>
      <div class="dialog-buttons">
        <button type="button" class="btn-cancel" @click="checkSources">检测搜索源</button>
        <button type="button" class="btn-cancel" @click="clearKeys">清除本机保存</button>
        <button type="button" class="btn-confirm" @click="saveKeys">保存</button>
        <button type="button" class="btn-cancel" @click="saveAndTest">保存并测试</button>
        <button type="button" class="btn-cancel" @click="close">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { store, toast } from '../workspace/store'

const amap = ref('')
const tdt = ref('')
const msg = ref(store.keySettings.msg || '')
const busy = ref(false)

function load() {
  amap.value = GeoSearch.geoKey('amap') || ''
  tdt.value = GeoSearch.geoKey('tianditu') || ''
}

function saveKeys(silent) {
  try {
    if (amap.value.trim()) localStorage.setItem('kinmap_amap_key', amap.value.trim())
    else localStorage.removeItem('kinmap_amap_key')
    if (tdt.value.trim()) localStorage.setItem('kinmap_tdt_key', tdt.value.trim())
    else localStorage.removeItem('kinmap_tdt_key')
  } catch (e) {}
  GeoSearch.reviveSources()
  if (!silent) toast('已保存（只存本浏览器）')
}

function clearKeys() {
  try {
    localStorage.removeItem('kinmap_amap_key')
    localStorage.removeItem('kinmap_tdt_key')
  } catch (e) {}
  amap.value = ''
  tdt.value = ''
  GeoSearch.reviveSources()
  toast('已清除本机 key（config.js 里填的仍生效）')
}

function checkSources() {
  if (busy.value) return
  busy.value = true
  msg.value = '正在检测各搜索源…（慢源最多等 15 秒）'
  GeoSearch.probeSources().then((res) => {
    const m = {}
    res.forEach((r) => { m[r.src] = r })
    GeoSearch.geoProbeSave(m)
    const fast = res.filter((r) => r.ok && r.ms < 3000).map((r) => r.src)
    const tip = fast.length
      ? '3 秒内可用的源：' + fast.join('、') + '（搜索会优先用它们）'
      : '没有 3 秒内可用的源 —— 建议配置高德 key（国内直连约 0.3 秒）或开启代理'
    msg.value = '检测结果：<br>' + GeoSearch.geoProbeHtml(res) + '<br><br>' + tip
  }).catch(() => {
    msg.value = '检测失败，请稍后重试'
  }).finally(() => { busy.value = false })
}

function saveAndTest() {
  saveKeys(true)
  const ak = GeoSearch.geoKey('amap')
  const tk = GeoSearch.geoKey('tianditu')
  if (!ak && !tk) { msg.value = '请先至少填一个 key'; return }
  msg.value = '测试中…'
  const jobs = []
  if (ak) {
    jobs.push(GeoSearch.geocodeAmap('北京市').then(
      (l) => '高德：✓ 可用（「北京市」返回 ' + l.length + ' 条）',
      (e) => '高德：✗ ' + (e && e.message ? e.message : '失败'),
    ))
  }
  if (tk) {
    jobs.push(GeoSearch.geocodeTianditu('北京市').then(
      (l) => '天地图：✓ 可用（返回 ' + l.length + ' 条）',
      (e) => '天地图：✗ ' + (e && e.message ? e.message : '失败'),
    ))
  }
  Promise.all(jobs).then((lines) => {
    msg.value = '测试结果：<br>' + lines.join('<br>')
  })
}

function close() {
  store.keySettings.open = false
  store.keySettings.msg = ''
}

onMounted(() => {
  load()
  if (store.keySettings.check) checkSources()
})
</script>