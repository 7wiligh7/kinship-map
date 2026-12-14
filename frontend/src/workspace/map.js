// 地图引擎：Leaflet 地图、瓦片缓存、区域边界/硬墙、绘制区域、地点标记、离线包。
// Vue 只负责界面；这里保留命令式地图交互。
import { reactive } from 'vue'

export const mapState = reactive({
  drawActive: false,
  addMode: false,
  drawSpan: '',
  drawOver: false,
  previewOutside: false,
  regionName: '',
})

const draw = {
  vertices: [],
  preview: null,
  vertexMarkers: [],
}

let map = null
let handlers = {}
let tileDefs = []
let tileKey = null
let tilesReady = false
let prefetchTimer = null
let addMode = false
let markerLayer = null
let regionLayer = null
let markers = {}
let selectedPlaceId = null
let locating = false
let locateTarget = null
let locateTimer = null

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/* ===== 瓦片层选项 ===== */

export function tileOpts(extra) {
  const o = {
    maxZoom: CONFIG.MAX_ZOOM,
    maxNativeZoom: CONFIG.TILE.MAX_NATIVE_ZOOM || CONFIG.MAX_ZOOM,
    keepBuffer: CONFIG.TILE.KEEP_BUFFER != null ? CONFIG.TILE.KEEP_BUFFER : 2,
    updateWhenIdle: CONFIG.TILE.UPDATE_WHEN_IDLE !== false,
    errorTileUrl: CONFIG.TILE.ERROR_TILE,
    detectRetina: false,
    tileSize: 256,
  }
  Object.keys(extra || {}).forEach((k) => { o[k] = extra[k] })
  return o
}

function makeCachedTileLayer() {
  return L.TileLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('img')
      const self = this
      const url = this.getTileUrl(coords)
      let settled = false

      function finish() {
        if (settled) return
        settled = true
        done(null, tile)
      }

      function showBlob(blob) {
        const objUrl = URL.createObjectURL(blob)
        tile.onload = function () {
          URL.revokeObjectURL(objUrl)
          finish()
        }
        tile.onerror = function () {
          URL.revokeObjectURL(objUrl)
          directImg()
        }
        tile.src = objUrl
      }

      function directImg() {
        tile.onload = function () { finish() }
        tile.onerror = function () {
          if (self.options.errorTileUrl) tile.src = self.options.errorTileUrl
          finish()
        }
        tile.src = url
      }

      function fromNetwork() {
        fetch(url, { mode: 'cors', credentials: 'omit' })
          .then((res) => {
            if (!res.ok) throw new Error('HTTP ' + res.status)
            return res.blob()
          })
          .then((blob) => {
            TileCache.put(url, blob)
            showBlob(blob)
          })
          .catch(directImg)
      }

      tile.alt = ''
      tile.setAttribute('role', 'presentation')
      if (!TileCache.available) {
        fromNetwork()
        return tile
      }
      TileCache.get(url).then((rec) => {
        if (rec && rec.blob) showBlob(rec.blob)
        else fromNetwork()
      })
      return tile
    },
  })
}

/* ===== 初始化 ===== */

export function initMap(el, h) {
  handlers = h || {}
  destroyMap()
  map = L.map(el, {
    center: CONFIG.CENTER,
    zoom: CONFIG.ZOOM,
    minZoom: CONFIG.MIN_ZOOM,
    maxZoom: CONFIG.MAX_ZOOM,
    maxBoundsViscosity: 1.0,
  })
  window.map = map
  if (map.zoomControl) map.zoomControl.setPosition('topright')

  tileDefs = []
  if (CONFIG.TILE.LOCAL) {
    tileDefs.push({ url: CONFIG.TILE.LOCAL, opts: { minZoom: CONFIG.MIN_ZOOM, zIndex: 0 } })
  }
  tileDefs.push({ url: CONFIG.TILE.NETWORK, opts: { attribution: CONFIG.TILE.ATTRIBUTION } })
  tileKey = null
  tilesReady = false

  markerLayer = L.layerGroup().addTo(map)
  regionLayer = L.layerGroup().addTo(map)
  markers = {}

  map.on('click', (e) => {
    if (draw.activeFlag) { addVertex(e.latlng); return }
    if (!addMode) return
    addMode = false
    mapState.addMode = false
    syncTileBounds()
    if (handlers.onPlaceRequest) handlers.onPlaceRequest(e.latlng)
  })
  map.on('dblclick', () => {
    if (draw.activeFlag) finishDraw()
  })
  map.on('zoomend', () => {
    if (!tilesReady) return
    schedulePrefetch()
  })
  map.on('moveend', () => {
    schedulePrefetch()
    if (locating) {
      const t = locateTarget
      const c = map.getCenter()
      const atTarget = !!(t && Math.abs(c.lat - t.lat) < 1e-6 && Math.abs(c.lng - t.lng) < 1e-6)
      if (!atTarget) return
      locating = false
      locateTarget = null
    }
    if (mapState.previewOutside) {
      const rb = regionBounds()
      if (rb && rb.contains(map.getCenter())) {
        setPreview(false)
        syncMapPan()
      }
    }
  })
  map.on('contextmenu', (e) => {
    if (draw.activeFlag || !addMode) return
    addMode = false
    mapState.addMode = false
    syncTileBounds()
    if (handlers.onPlaceRequest) handlers.onPlaceRequest(e.latlng)
  })

  const onViewportChange = () => {
    if (!map) return
    map.invalidateSize()
    syncMapPan()
    if (handlers.onResize) handlers.onResize()
  }
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('orientationchange', onViewportChange)
  map._kinResize = onViewportChange
  return map
}

export function destroyMap() {
  if (!map) return
  if (map._kinResize) {
    window.removeEventListener('resize', map._kinResize)
    window.removeEventListener('orientationchange', map._kinResize)
  }
  try { map.remove() } catch (e) {}
  map = null
  window.map = null
  markerLayer = null
  regionLayer = null
  markers = {}
  tileDefs = []
  tilesReady = false
  tileKey = null
  draw.activeFlag = false
  draw.vertices = []
  draw.preview = null
  draw.vertexMarkers = []
  selectedPlaceId = null
  addMode = false
  mapState.addMode = false
  mapState.drawActive = false
  mapState.drawSpan = ''
  mapState.drawOver = false
  mapState.previewOutside = false
  mapState.regionName = ''
  locating = false
  locateTarget = null
  if (locateTimer) { clearTimeout(locateTimer); locateTimer = null }
  if (prefetchTimer) { clearTimeout(prefetchTimer); prefetchTimer = null }
}

export function activate() {
  tilesReady = true
  syncTileBounds()
}

export function invalidate() {
  if (map) map.invalidateSize()
}

/* ===== 区域边界 / 平移硬墙 ===== */

function padRegionPolygon(poly) {
  const b = L.latLngBounds(poly)
  const c = b.getCenter()
  const ratio = CONFIG.VIEW.EXPAND_RATIO != null ? CONFIG.VIEW.EXPAND_RATIO : 0.25
  const minSpanLat = (CONFIG.VIEW.MARGIN_KM != null ? CONFIG.VIEW.MARGIN_KM : 1) / 110.574
  const minSpanLng = minSpanLat / Math.max(1e-6, Math.cos(c.lat * Math.PI / 180))
  const spanLat = b.getNorth() - b.getSouth()
  const spanLng = b.getEast() - b.getWest()
  if (spanLat < minSpanLat && spanLng < minSpanLng) {
    const km = CONFIG.VIEW.MARGIN_KM != null ? CONFIG.VIEW.MARGIN_KM : 1
    const mLat = km / 110.574
    const mLng = km / (111.32 * Math.cos(c.lat * Math.PI / 180))
    return L.latLngBounds(
      [b.getSouth() - mLat, b.getWest() - mLng],
      [b.getNorth() + mLat, b.getEast() + mLng],
    )
  }
  return b.pad(ratio)
}

export function activeRegion(data) {
  if (!data) return null
  return data.regions.filter((r) => r.id === data.activeRegionId)[0] || null
}

function regionBounds() {
  const data = handlers.getData ? handlers.getData() : null
  if (!data || draw.activeFlag || addMode) return null
  const r = activeRegion(data)
  if (!r || !r.polygon || r.polygon.length < 3) return null
  return padRegionPolygon(r.polygon)
}

function regionTileBounds() {
  if (!CONFIG.TILE_LIMIT_TO_REGION) return null
  return regionBounds()
}

export function setPreview(on) {
  mapState.previewOutside = on
  if (handlers.onPreviewChange) handlers.onPreviewChange(on)
}

function capZoomFor(b) {
  const c = b.getCenter()
  const size = map.getSize()
  const kmW = (b.getEast() - b.getWest()) * 111.32 * Math.cos(c.lat * Math.PI / 180)
  const kmH = (b.getNorth() - b.getSouth()) * 110.574
  function zFor(px, km) {
    const mpp = km * 1000 / Math.max(1, px)
    return Math.log(156543.03392 * Math.cos(c.lat * Math.PI / 180) / mpp) / Math.LN2
  }
  return Math.max(zFor(size.x, kmW), zFor(size.y, kmH))
}

export function syncMapPan() {
  if (!map) return
  const b = regionBounds()
  if (b && !mapState.previewOutside) {
    map.setMaxBounds(b)
    const zMin = capZoomFor(b)
    if (isFinite(zMin)) map.setMinZoom(Math.max(CONFIG.MIN_ZOOM, Math.min(zMin, CONFIG.MAX_ZOOM)))
    if (!b.contains(map.getCenter())) map.panInsideBounds(b, { animate: false })
  } else {
    map.setMaxBounds(null)
    map.setMinZoom(CONFIG.MIN_ZOOM)
  }
}

export function fitRegion(r) {
  if (!map || !r || !r.polygon || r.polygon.length < 3) return
  setPreview(false)
  const poly = L.latLngBounds(r.polygon)
  const c = poly.getCenter()
  const size = map.getSize()
  const ratio = CONFIG.VIEW.EXPAND_RATIO != null ? CONFIG.VIEW.EXPAND_RATIO : 0.25
  function zFor(px, kmSpan) {
    const mpp = kmSpan * 1000 / Math.max(1, px)
    return Math.log(156543.03392 * Math.cos(c.lat * Math.PI / 180) / mpp) / Math.LN2
  }
  const spanW = (poly.getEast() - poly.getWest()) * 111.32 * Math.cos(c.lat * Math.PI / 180)
  const spanH = (poly.getNorth() - poly.getSouth()) * 110.574
  const capW = spanW * (1 + 2 * ratio)
  const capH = spanH * (1 + 2 * ratio)
  let zoom = Math.min(
    Math.min(zFor(size.x, spanW), zFor(size.y, spanH)),
    Math.max(zFor(size.x, capW), zFor(size.y, capH)),
  )
  zoom = Math.max(zoom, CONFIG.MIN_ZOOM)
  zoom = Math.min(zoom, CONFIG.MAX_ZOOM)
  const snap = map.options.zoomSnap
  const oldMin = map.options.minZoom
  map.options.zoomSnap = 0
  map.options.minZoom = CONFIG.MIN_ZOOM
  try {
    map.setView(poly.getCenter(), zoom, { animate: false })
  } finally {
    map.options.zoomSnap = snap
    map.options.minZoom = oldMin
  }
  tileKey = null
  syncTileBounds()
}

function fitData(force) {
  if (!map) return
  const data = handlers.getData ? handlers.getData() : null
  const pts = []
  ;((data && data.places) || []).forEach((pl) => {
    if (pl.lat != null && pl.lng != null) pts.push([pl.lat, pl.lng])
  })
  if (pts.length) {
    map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: CONFIG.VIEW.MAX_ZOOM, animate: false })
  } else if (force) {
    map.setView(CONFIG.CENTER, CONFIG.VIEW.MAX_ZOOM, { animate: false })
  }
}

export function fitActiveRegion(data) {
  if (!map) return
  const r = activeRegion(data)
  if (r) fitRegion(r)
  else fitData(true)
}

export function backToRegion(data) {
  const r = activeRegion(data)
  if (r) fitRegion(r)
}

/* ===== 渲染区域 / 地点标记 ===== */

export function renderAll(data, opts) {
  if (!map || !markerLayer) return
  markerLayer.clearLayers()
  markers = {}
  const rootId = data ? Places.effectiveRootId(data) : null
  ;((data && data.places) || []).forEach((pl) => {
    if (pl.lat == null || pl.lng == null) return
    const people = Places.peopleAt(data, pl.id)
    const isRoot = people.some((p) => p.id === rootId)
    const html = '<span class="bl-label' + (isRoot ? ' root' : '') +
      (pl.id === selectedPlaceId ? ' selected' : '') + '">' + esc(pl.name) +
      (people.length ? '<i class="bl-count">' + people.length + '</i>' : '') + '</span>'
    const icon = L.divIcon({ className: 'bl-anchor', html, iconSize: [0, 0], iconAnchor: [0, 0] })
    const m = L.marker([pl.lat, pl.lng], { icon, keyboard: false }).addTo(markerLayer)
    m.on('click', () => {
      addMode = false
      mapState.addMode = false
      if (handlers.onPlaceClick) handlers.onPlaceClick(pl.id)
    })
    m.on('contextmenu', (e) => {
      addMode = false
      mapState.addMode = false
      if (handlers.onPlaceContext) handlers.onPlaceContext(e.originalEvent, pl.id)
    })
    markers[pl.id] = m
  })
  renderRegions(data)
  if (opts && opts.fit) fitData(false)
}

/** 高亮当前选中的地点标记；传 null 取消。 */
export function setSelectedPlace(id) {
  selectedPlaceId = id || null
  Object.keys(markers).forEach((pid) => {
    const marker = markers[pid]
    const el = marker && marker.getElement ? marker.getElement() : null
    const label = el ? el.querySelector('.bl-label') : null
    if (label) label.classList.toggle('selected', pid === selectedPlaceId)
  })
}

export function renderRegions(data) {
  if (!map || !regionLayer) return
  regionLayer.clearLayers()
  const regions = (data && data.regions) || []
  const cur = activeRegion(data)
  mapState.regionName = cur ? cur.name : (regions.length ? regions[0].name : '未划定')
  regions.forEach((r) => {
    const isActive = data && r.id === data.activeRegionId
    L.polygon(r.polygon, {
      color: isActive ? '#d32f2f' : '#666',
      weight: 2,
      dashArray: '6 5',
      fill: isActive,
      fillColor: '#d32f2f',
      fillOpacity: 0.04,
      interactive: false,
    }).addTo(regionLayer)
    L.marker(KinGeo.polyCenter(r.polygon), {
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: 'region-label-anchor',
        html: '<span class="map-region-label' + (isActive ? ' active' : '') + '">' + esc(r.name) + '</span>',
        iconSize: [0, 0],
      }),
    }).addTo(regionLayer)
  })
  syncTileBounds()
}

/* ===== 瓦片加载 ===== */

function buildTiles() {
  if (!map || !tileDefs) return
  const b = regionTileBounds()
  tileDefs.forEach((d) => {
    const old = d.layer
    const opts = tileOpts(d.opts)
    if (b) opts.bounds = b
    const Cached = makeCachedTileLayer()
    const layer = new Cached(d.url, opts)
    d.layer = layer
    layer.addTo(map)
    if (old) {
      let dropped = false
      const drop = () => {
        if (dropped) return
        dropped = true
        map.removeLayer(old)
      }
      layer.once('load', drop)
      layer.once('tileload', () => { setTimeout(drop, 600) })
      setTimeout(drop, 3000)
    }
  })
}

function syncTileBounds() {
  if (!map || !tileDefs) return
  const data = handlers.getData ? handlers.getData() : null
  const r = activeRegion(data)
  let key
  if (!CONFIG.TILE_LIMIT_TO_REGION || draw.activeFlag || addMode || !r) {
    key = 'none'
  } else {
    key = r.id + '|' + r.polygon.length + '|' + r.polygon[0][0].toFixed(5) + ',' + r.polygon[0][1].toFixed(5)
  }
  if (key !== tileKey && tilesReady !== false) {
    tileKey = key
    buildTiles()
  }
  syncMapPan()
}

function tileUrlFor(tpl, z, x, y) {
  return String(tpl).replace('{z}', z).replace('{x}', x).replace('{y}', y)
}

function schedulePrefetch() {
  if (CONFIG.TILE.PREFETCH === false) return
  if (prefetchTimer) clearTimeout(prefetchTimer)
  prefetchTimer = setTimeout(prefetchNextLevel, 800)
}

function prefetchNextLevel() {
  if (!map || !tileDefs || !tileDefs.length) return
  if (!TileCache.available) return
  const d = tileDefs[tileDefs.length - 1]
  if (!d || !d.url) return
  const nextZ = map.getZoom() + 1
  if (nextZ > CONFIG.MAX_ZOOM) return
  let nw, se
  try {
    const bounds = map.getBounds()
    nw = map.project(bounds.getNorthWest(), nextZ)
    se = map.project(bounds.getSouthEast(), nextZ)
  } catch (e) { return }
  const max = Math.pow(2, nextZ) - 1
  const x0 = Math.max(0, Math.floor(nw.x / 256))
  const x1 = Math.min(max, Math.floor(se.x / 256))
  const y0 = Math.max(0, Math.floor(nw.y / 256))
  const y1 = Math.min(max, Math.floor(se.y / 256))
  let n = 0
  for (let x = x0; x <= x1 && n < 24; x++) {
    for (let y = y0; y <= y1 && n < 24; y++) {
      TileCache.warm(tileUrlFor(d.url, nextZ, x, y))
      n++
    }
  }
}

/* ===== 离线包 ===== */

export function offlinePlan(data) {
  const r = activeRegion(data)
  if (!r || !r.polygon || r.polygon.length < 3 || !map) return null
  const b = padRegionPolygon(r.polygon)
  const cfg = CONFIG.TILE.OFFLINE || {}
  const budget = cfg.MAX_TILES || 2500
  const z0 = Math.max(0, Math.floor(map.getMinZoom()))
  const z1 = CONFIG.MAX_ZOOM
  const levels = []
  let total = 0
  for (let z = z0; z <= z1; z++) {
    const t = tileRangeForBounds(b, z)
    if (!t.count) continue
    if (total + t.count > budget && levels.length) break
    levels.push({ z, count: t.count })
    total += t.count
  }
  if (!levels.length) return null
  return {
    region: r,
    levels,
    total,
    firstZ: levels[0].z,
    lastZ: levels[levels.length - 1].z,
    mb: total * (cfg.AVG_TILE_KB || 12) / 1024,
    bounds: { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
  }
}

function tileRangeForBounds(bounds, z) {
  const nw = map.project(bounds.getNorthWest(), z)
  const se = map.project(bounds.getSouthEast(), z)
  const max = Math.pow(2, z) - 1
  const x0 = Math.max(0, Math.floor(nw.x / 256))
  const x1 = Math.min(max, Math.floor(se.x / 256))
  const y0 = Math.max(0, Math.floor(nw.y / 256))
  const y1 = Math.min(max, Math.floor(se.y / 256))
  return { x0, x1, y0, y1, count: Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) }
}

export function downloadOffline(plan, hooks) {
  hooks = hooks || {}
  const d = tileDefs && tileDefs[tileDefs.length - 1]
  if (!d || !d.url || !plan) return Promise.resolve({ done: 0, total: 0, failed: 0, bytes: 0 })
  const cfg = CONFIG.TILE.OFFLINE || {}
  const conc = Math.max(1, cfg.CONCURRENCY || 4)
  const urls = []
  const bounds = L.latLngBounds([
    [plan.bounds.south, plan.bounds.west],
    [plan.bounds.north, plan.bounds.east],
  ])
  plan.levels.forEach((lv) => {
    const t = tileRangeForBounds(bounds, lv.z)
    for (let x = t.x0; x <= t.x1; x++) {
      for (let y = t.y0; y <= t.y1; y++) urls.push(tileUrlFor(d.url, lv.z, x, y))
    }
  })
  if (!urls.length) return Promise.resolve({ done: 0, total: 0, failed: 0, bytes: 0 })

  let done = 0
  let failed = 0
  let bytes = 0
  let i = 0
  let finished = false
  let cancelled = false

  return new Promise((resolve) => {
    const render = () => {
      if (hooks.onProgress) hooks.onProgress({ done, total: urls.length, failed, bytes })
    }
    const finish = () => {
      if (finished) return
      finished = true
      resolve({ done, total: urls.length, failed, bytes })
    }
    const next = () => {
      if (finished) return
      if (hooks.isCancelled && hooks.isCancelled()) { cancelled = true; finish(); return }
      if (i >= urls.length) return
      const url = urls[i++]
      const step = () => {
        done++
        render()
        if (done >= urls.length) finish()
        else next()
      }
      TileCache.get(url).then((rec) => {
        if (rec && rec.blob) {
          bytes += rec.blob.size || 0
          step()
          return
        }
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
        const timer = ctrl ? setTimeout(() => { ctrl.abort() }, 15000) : null
        fetch(url, { mode: 'cors', credentials: 'omit', signal: ctrl ? ctrl.signal : undefined })
          .then((res) => (res.ok ? res.blob() : null))
          .then((blob) => {
            if (blob) { TileCache.put(url, blob); bytes += blob.size || 0 }
            else failed++
          })
          .catch(() => { failed++ })
          .then(() => {
            if (timer) clearTimeout(timer)
            if (cancelled || (hooks.isCancelled && hooks.isCancelled())) { cancelled = true; finish(); return }
            step()
          })
      }).catch(() => {
        failed++
        step()
      })
    }
    render()
    for (let k = 0; k < conc; k++) next()
  })
}

/* ===== 绘制区域 ===== */

export function startDraw() {
  if (!map || draw.activeFlag) return
  setPreview(false)
  draw.activeFlag = true
  mapState.drawActive = true
  draw.vertices = []
  draw.vertexMarkers = []
  if (map.doubleClickZoom) map.doubleClickZoom.disable()
  syncTileBounds()
  updateDrawSpan()
}

function updateDrawSpan() {
  if (!draw.activeFlag || draw.vertices.length < 2) {
    mapState.drawSpan = ''
    mapState.drawOver = false
    return
  }
  const km = KinGeo.spanKmOf(draw.vertices)
  mapState.drawSpan = '当前跨度约 ' + (km < 10 ? km.toFixed(1) : Math.round(km)) + ' km / 上限 ' + CONFIG.REGION_MAX_SPAN_KM + ' km'
  mapState.drawOver = km > CONFIG.REGION_MAX_SPAN_KM
}

export function addVertex(latlng) {
  const last = draw.vertices[draw.vertices.length - 1]
  if (last && Math.abs(last[0] - latlng.lat) < 1e-7 && Math.abs(last[1] - latlng.lng) < 1e-7) return
  draw.vertices.push([latlng.lat, latlng.lng])
  const mk = L.circleMarker(latlng, {
    radius: 5, color: '#d32f2f', fillColor: '#fff', fillOpacity: 1, weight: 2,
  }).addTo(map)
  draw.vertexMarkers.push(mk)
  if (draw.preview) map.removeLayer(draw.preview)
  draw.preview = L.polyline(draw.vertices, { color: '#d32f2f', weight: 2, dashArray: '5 4' }).addTo(map)
  updateDrawSpan()
}

export function undoVertex() {
  if (!draw.vertices.length) return
  draw.vertices.pop()
  const mk = draw.vertexMarkers.pop()
  if (mk) map.removeLayer(mk)
  if (draw.preview) { map.removeLayer(draw.preview); draw.preview = null }
  if (draw.vertices.length) {
    draw.preview = L.polyline(draw.vertices, { color: '#d32f2f', weight: 2, dashArray: '5 4' }).addTo(map)
  }
  updateDrawSpan()
}

export function cleanupDraw() {
  draw.activeFlag = false
  mapState.drawActive = false
  if (draw.preview && map) { map.removeLayer(draw.preview); draw.preview = null }
  draw.vertexMarkers.forEach((m) => { if (map) map.removeLayer(m) })
  draw.vertexMarkers = []
  draw.vertices = []
  mapState.drawSpan = ''
  mapState.drawOver = false
  if (map && map.doubleClickZoom) map.doubleClickZoom.enable()
  syncTileBounds()
}

export function finishDraw() {
  if (draw.vertices.length < 3) {
    if (handlers.toast) handlers.toast('至少需要 3 个顶点')
    return
  }
  const bad = KinGeo.regionInvalidReason(draw.vertices)
  if (bad) {
    cleanupDraw()
    if (handlers.toast) handlers.toast(bad + '，已撤销本次框选，请重新划定', 4000)
    return
  }
  if (handlers.onRegionVertices) handlers.onRegionVertices(draw.vertices.slice())
}

/* ===== 定位 ===== */

export function flyToResult(r) {
  if (!map || !r) return { outside: false, switched: false }
  const data = handlers.getData ? handlers.getData() : null
  const b = r.bbox ? L.latLngBounds([[r.bbox.south, r.bbox.west], [r.bbox.north, r.bbox.east]]) : null
  const anchor = b ? b.getCenter() : L.latLng(r.lat, r.lng)
  let switched = false

  if (data && data.regions.length) {
    for (let ri = 0; ri < data.regions.length; ri++) {
      const rg = data.regions[ri]
      if (rg.polygon && rg.polygon.length >= 3 && L.latLngBounds(rg.polygon).contains(anchor)) {
        if (rg.id !== data.activeRegionId) {
          if (handlers.onSwitchRegion) handlers.onSwitchRegion(rg.id)
          switched = true
        }
        break
      }
    }
    if (switched) return { outside: false, switched: true }
  }

  const panB = map.options.maxBounds
  const outside = !!(panB && !panB.contains(anchor))
  if (outside) {
    setPreview(true)
    map.setMaxBounds(null)
    map.setMinZoom(CONFIG.MIN_ZOOM)
  }

  locating = true
  locateTarget = { lat: anchor.lat, lng: anchor.lng }
  if (locateTimer) clearTimeout(locateTimer)
  locateTimer = setTimeout(() => {
    locating = false
    locateTarget = null
  }, 1600)
  if (map.stop) map.stop()
  let zoom
  if (b) {
    zoom = map.getBoundsZoom(b, false, L.point(80, 80))
    zoom = Math.max(CONFIG.MIN_ZOOM, Math.min(zoom, CONFIG.MAX_ZOOM))
  } else {
    zoom = Math.min(CONFIG.MAX_ZOOM, Math.max(17, map.getZoom()))
  }
  map.setView([anchor.lat, anchor.lng], zoom, { animate: false })
  return { outside, switched: false }
}

export function flyToPlace(place) {
  if (!map || !place || place.lat == null || place.lng == null) return
  map.setView([place.lat, place.lng], Math.max(map.getZoom(), 17))
}

export function startAddPlace() {
  if (!map) return false
  if (addMode) {
    addMode = false
    mapState.addMode = false
    syncTileBounds()
    return false
  }
  addMode = true
  mapState.addMode = true
  tileKey = null
  syncTileBounds()
  return true
}

export function locateMe() {
  if (!navigator.geolocation) {
    if (handlers.toast) handlers.toast('当前浏览器不支持定位')
    return
  }
  if (handlers.toast) handlers.toast('正在定位…', 8000)
  navigator.geolocation.getCurrentPosition((pos) => {
    const ll = [pos.coords.latitude, pos.coords.longitude]
    const b = map && map.options.maxBounds
    if (b && !b.contains(ll)) {
      if (handlers.toast) handlers.toast('定位成功，但你的位置在当前区域外，地图未移动')
      return
    }
    map.setView(ll, Math.max(map.getZoom(), 16))
  }, () => {
    if (handlers.toast) handlers.toast('无法获取定位，请检查浏览器权限')
  }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 })
}