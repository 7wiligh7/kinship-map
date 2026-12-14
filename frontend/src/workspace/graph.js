// 关系图引擎：蛛网布局 + SVG 渲染 + 拖动/缩放/惯性/悬停高亮。
import { computeKinship, effectiveRootId } from './store'

let graphView = null
let body = null
let hooks = {}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function data() {
  return hooks.getData ? hooks.getData() : null
}

function graphGenText(gen) {
  if (gen == null) return '辈分未明'
  if (gen < 0) return '高 ' + (-gen) + ' 辈'
  if (gen > 0) return '低 ' + gen + ' 辈'
  return '同辈'
}

function graphBoxGap(a, b) {
  const gx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)))
  const gy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)))
  return Math.sqrt(gx * gx + gy * gy)
}

function graphRingLabelPoint(g, ring) {
  const tw = GraphLayout.textWidth(ring.label, 10) + 12
  const th = 16
  let best = { x: g.center.x, y: g.center.y - ring.r - 16, gap: -1 }
  for (let deg = 0; deg < 360; deg += 6) {
    const a = deg * Math.PI / 180
    const x = g.center.x + Math.cos(a) * (ring.r + 16)
    const y = g.center.y + Math.sin(a) * (ring.r + 16)
    const box = { x: x - tw / 2, y: y - th / 2, w: tw, h: th }
    if (box.x < 4 || box.y < 4 || box.x + box.w > g.width - 4 || box.y + box.h > g.height - 4) continue
    let gap = Infinity
    for (let i = 0; i < g.nodes.length; i++) {
      const n = g.nodes[i]
      const nb = {
        x: n.x - n.w / 2 - 5,
        y: n.y - n.h / 2 - 5,
        w: n.w + 10,
        h: n.h + 10 + (n.titleText ? 16 : 0),
      }
      const d = graphBoxGap(box, nb)
      if (d < gap) gap = d
    }
    if (gap > best.gap) best = { x, y, gap }
    if (best.gap > 24) break
  }
  return { x: best.x, y: best.y }
}

function stopGraphAnim() {
  if (graphView && graphView.anim) {
    cancelAnimationFrame(graphView.anim)
    graphView.anim = 0
  }
}

function applyGraphTransform() {
  if (!graphView || !graphView.vp) return
  const v = graphView
  const tx = Math.round(v.tx * 100) / 100
  const ty = Math.round(v.ty * 100) / 100
  const s = Math.round(v.scale * 1000) / 1000
  v.vp.setAttribute('transform', 'translate(' + tx + ' ' + ty + ') scale(' + s + ')')
}

function graphBodySize() {
  if (!body) return { w: 0, h: 0 }
  return { w: body.clientWidth || 0, h: body.clientHeight || 0 }
}

function clampGraphView() {
  if (!graphView) return
  const v = graphView
  const size = graphBodySize()
  if (!size.w || !size.h) return
  if (v.scale < v.minScale) v.scale = v.minScale
  if (v.scale > v.maxScale) v.scale = v.maxScale
  const cw = v.g.width * v.scale
  const ch = v.g.height * v.scale
  const over = 48
  if (cw <= size.w) v.tx = Math.max(0, Math.min(size.w - cw, v.tx))
  else v.tx = Math.max(size.w - cw - over, Math.min(over, v.tx))
  if (ch <= size.h) v.ty = Math.max(0, Math.min(size.h - ch, v.ty))
  else v.ty = Math.max(size.h - ch - over, Math.min(over, v.ty))
}

function setGraphView(t) {
  if (!graphView) return
  graphView.scale = t.scale
  graphView.tx = t.tx
  graphView.ty = t.ty
  clampGraphView()
  applyGraphTransform()
}

function animateGraphView(target, duration) {
  if (!graphView) return
  stopGraphAnim()
  const v = graphView
  const from = { scale: v.scale, tx: v.tx, ty: v.ty }
  const start = Date.now()
  duration = duration || 220
  function frame() {
    if (!graphView || graphView !== v) return
    const t = Math.min(1, (Date.now() - start) / duration)
    const e = 1 - Math.pow(1 - t, 3)
    v.scale = from.scale + (target.scale - from.scale) * e
    v.tx = from.tx + (target.tx - from.tx) * e
    v.ty = from.ty + (target.ty - from.ty) * e
    clampGraphView()
    applyGraphTransform()
    if (t < 1) v.anim = requestAnimationFrame(frame)
    else v.anim = 0
  }
  v.anim = requestAnimationFrame(frame)
}

function zoomGraphAt(px, py, factor, animate) {
  if (!graphView) return
  const v = graphView
  const t = GraphLayout.zoomTransform(
    { scale: v.scale, tx: v.tx, ty: v.ty },
    px, py, factor, v.minScale, v.maxScale,
  )
  if (animate) animateGraphView(t, 200)
  else setGraphView(t)
}

function fitGraphView(animate) {
  if (!graphView) return
  const size = graphBodySize()
  if (!size.w || !size.h) return
  const v = graphView
  const t = GraphLayout.fitTransform(v.g.width, v.g.height, size.w, size.h, 26, 0.05, 2.5)
  v.fitScale = t.scale
  v.minScale = Math.min(0.08, t.scale * 0.45)
  v.maxScale = Math.max(3.5, t.scale * 6)
  if (animate) animateGraphView(t, 240)
  else setGraphView(t)
}

export function zoomGraph(dir) {
  const size = graphBodySize()
  if (dir === 'fit') { fitGraphView(true); return }
  zoomGraphAt(size.w / 2, size.h / 2, dir === 'in' ? 1.45 : 1 / 1.45, true)
}

function startGraphInertia(vx, vy) {
  if (!graphView) return
  const v = graphView
  vx = Math.max(-2.5, Math.min(2.5, vx))
  vy = Math.max(-2.5, Math.min(2.5, vy))
  if (Math.abs(vx) + Math.abs(vy) < 0.02) return
  stopGraphAnim()
  let last = Date.now()
  function frame() {
    if (!graphView || graphView !== v) return
    const now = Date.now()
    const dt = Math.min(48, Math.max(1, now - last))
    last = now
    v.tx += vx * dt
    v.ty += vy * dt
    clampGraphView()
    applyGraphTransform()
    const f = Math.pow(0.92, dt / 16.7)
    vx *= f
    vy *= f
    if (Math.abs(vx) + Math.abs(vy) > 0.04) v.anim = requestAnimationFrame(frame)
    else v.anim = 0
  }
  v.anim = requestAnimationFrame(frame)
}

function bindGraphEvents(svg) {
  if (!graphView) return
  const v = graphView

  function local(e) {
    const r = v.body.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  function pointerIds() { return Object.keys(v.pointers) }
  function pointerCount() { return pointerIds().length }

  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    stopGraphAnim()
    const p = local(e)
    v.pointers[e.pointerId] = { x: p.x, y: p.y, lx: p.x, ly: p.y, lt: Date.now(), vx: 0, vy: 0 }
    v.moved = false
    if (pointerCount() === 1) {
      v.pinch = null
      v.drag = { id: e.pointerId, tx: v.tx, ty: v.ty, startX: p.x, startY: p.y, active: false }
    } else if (pointerCount() === 2) {
      const ids = pointerIds()
      const a = v.pointers[ids[0]]
      const b = v.pointers[ids[1]]
      v.pinch = {
        ids,
        d0: Math.max(1, Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2))),
        mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        view0: { scale: v.scale, tx: v.tx, ty: v.ty },
      }
      v.drag = null
      v.moved = true
    }
  })

  svg.addEventListener('pointermove', (e) => {
    const p = v.pointers[e.pointerId]
    if (!p) return
    const loc = local(e)
    const now = Date.now()
    const dt = Math.max(1, now - (p.lt || now))
    p.vx = (loc.x - p.lx) / dt
    p.vy = (loc.y - p.ly) / dt
    p.lx = loc.x
    p.ly = loc.y
    p.lt = now
    p.x = loc.x
    p.y = loc.y

    if (v.pinch) {
      const ids = v.pinch.ids
      const a = v.pointers[ids[0]]
      const b = v.pointers[ids[1]]
      if (!a || !b) return
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const d = Math.max(1, Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2)))
      const t = GraphLayout.zoomTransform(
        v.pinch.view0, v.pinch.mid0.x, v.pinch.mid0.y,
        d / v.pinch.d0, v.minScale, v.maxScale,
      )
      t.tx += mid.x - v.pinch.mid0.x
      t.ty += mid.y - v.pinch.mid0.y
      setGraphView(t)
      e.preventDefault()
      return
    }

    if (v.drag && v.drag.id === e.pointerId) {
      const dx = loc.x - v.drag.startX
      const dy = loc.y - v.drag.startY
      if (!v.drag.active && Math.abs(dx) + Math.abs(dy) > 3) {
        v.drag.active = true
        v.moved = true
        try { svg.setPointerCapture(e.pointerId) } catch (err) {}
        svg.classList.add('dragging')
      }
      if (v.drag.active) {
        v.tx = v.drag.tx + dx
        v.ty = v.drag.ty + dy
        clampGraphView()
        applyGraphTransform()
        e.preventDefault()
      }
    }
  })

  function endPointer(e) {
    const p = v.pointers[e.pointerId]
    if (!p) return
    const wasDrag = !!(v.drag && v.drag.id === e.pointerId && v.drag.active)
    const wasPinch = !!v.pinch

    if (v.pinch && (e.pointerId === v.pinch.ids[0] || e.pointerId === v.pinch.ids[1])) {
      v.pinch = null
      delete v.pointers[e.pointerId]
      const rest = pointerIds()
      if (rest.length === 1) {
        const q = v.pointers[rest[0]]
        v.drag = { id: rest[0], tx: v.tx, ty: v.ty, startX: q.x, startY: q.y, active: false }
      }
    } else {
      delete v.pointers[e.pointerId]
      if (v.drag && v.drag.id === e.pointerId) {
        v.drag = null
        if (wasDrag) startGraphInertia(p.vx, p.vy)
      }
    }

    if (wasDrag || wasPinch) {
      setTimeout(() => {
        if (graphView === v) v.moved = false
      }, 0)
    }
    try {
      if (svg.hasPointerCapture && svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId)
    } catch (err2) {}
    if (!pointerCount()) svg.classList.remove('dragging')
  }
  svg.addEventListener('pointerup', endPointer)
  svg.addEventListener('pointercancel', endPointer)

  svg.addEventListener('wheel', (e) => {
    e.preventDefault()
    const p = local(e)
    let dy = e.deltaY
    if (e.deltaMode === 1) dy *= 16
    else if (e.deltaMode === 2) dy *= 100
    zoomGraphAt(p.x, p.y, Math.exp(-dy * 0.0018), false)
  }, { passive: false })

  svg.addEventListener('dblclick', (e) => {
    e.preventDefault()
    const p = local(e)
    if (v.scale >= v.fitScale * 1.5) fitGraphView(true)
    else zoomGraphAt(p.x, p.y, 1.9, true)
  })
}

function edgeColorClass(e, genById) {
  if (e.kind === 'spouse') return 'g-edge-spouse'
  if (e.kind === 'sibling') return 'g-edge-sibling'
  if (e.kind === 'descent') {
    const ga = genById.get(e.a)
    const gb = genById.get(e.b)
    if (ga != null && gb != null && gb > ga) return 'g-edge-descendant'
    if (ga != null && gb != null && gb < ga) return 'g-edge-ancestor'
    return 'g-edge-sibling'
  }
  if (e.kind === 'kin') return 'g-edge-inlaw'
  return 'g-edge-other'
}

export function renderGraph(container, h) {
  body = container
  hooks = h || hooks
  if (!body) return
  stopGraphAnim()
  graphView = null
  const d = data()
  const persons = d ? d.persons : []
  if (!persons.length) {
    body.innerHTML = '<div class="graph-empty">还没有人物数据，先在地图上添加人物</div>'
    return
  }
  const k = computeKinship()
  const rootId = effectiveRootId()
  if (!k || !rootId) {
    body.innerHTML = '<div class="graph-empty">称谓推算暂不可用：检查人物关系数据</div>'
    return
  }
  const g = GraphLayout.radial({
    persons: d.persons,
    relations: d.relations,
    labels: k.labels,
    rootId,
    groupByPlace: true,
  })
  if (!g.nodes.length) {
    body.innerHTML = '<div class="graph-empty">还没有可排布的人物</div>'
    return
  }
  const r1 = (v) => Math.round(v * 10) / 10

  const parts = []
  const outerR = g.rings.length ? g.rings[g.rings.length - 1].r : 0
  for (let si = 0; si < 12; si++) {
    const sa = si * Math.PI / 6
    parts.push('<line class="g-spoke" x1="' + r1(g.center.x) + '" y1="' + r1(g.center.y) +
      '" x2="' + r1(g.center.x + Math.cos(sa) * outerR) +
      '" y2="' + r1(g.center.y + Math.sin(sa) * outerR) + '"></line>')
  }
  g.rings.forEach((ring) => {
    parts.push('<circle class="g-ring' + (ring.unreach ? ' g-ring-unreach' : '') +
      '" cx="' + r1(g.center.x) + '" cy="' + r1(g.center.y) + '" r="' + r1(ring.r) + '"></circle>')
  })
  g.rings.forEach((ring) => {
    const lp = graphRingLabelPoint(g, ring)
    parts.push('<text class="g-ring-label' + (ring.unreach ? ' unreach' : '') +
      '" x="' + r1(lp.x) + '" y="' + r1(lp.y + 3.5) + '" text-anchor="middle">' +
      esc(ring.label) + '</text>')
  })

  const genById = new Map(g.nodes.map((n) => [n.id, n.gen]))
  g.edges.forEach((e) => {
    const ri = esc(e.ris.join(' '))
    let cls = 'g-edge ' + edgeColorClass(e, genById)
    if (e.far) cls += ' g-edge-far'
    if (e.curved) cls += ' g-edge-arc'
    parts.push('<path class="' + cls + '" data-ri="' + ri + '" data-a="' + esc(e.a) +
      '" data-b="' + esc(e.b) + '" d="' + e.d + '">' +
      '<title>' + esc(e.title) + '</title></path>')
  })

  g.labels.forEach((l) => {
    parts.push('<text class="g-edge-label" data-ri="' + esc(l.ris.join(' ')) + '" x="' + r1(l.x) +
      '" y="' + r1(l.y) + '" text-anchor="' + l.anchor + '">' + esc(l.text) + '</text>')
  })

  g.nodes.forEach((n) => {
    let tip = n.name
    if (n.alias && n.alias.length) tip += '（又叫 ' + n.alias.join('、') + '）'
    tip += n.isRoot ? ' · 圆心' : (n.unreach ? ' · 未连通' : ' · ' + graphGenText(n.gen))
    const top = n.y - n.h / 2
    parts.push('<g class="g-node' + (n.isRoot ? ' root' : '') + (n.unreach ? ' unreach' : '') +
      '" data-id="' + esc(n.id) + '">' +
      '<title>' + esc(tip) + '</title>')
    if (n.isRoot) {
      parts.push('<circle class="g-root-halo" cx="' + r1(n.x) + '" cy="' + r1(n.y) +
        '" r="' + r1(Math.max(n.w / 2 + 12, 38)) + '"></circle>')
    }
    parts.push('<rect x="' + r1(n.x - n.w / 2) + '" y="' + r1(top) + '" width="' + r1(n.w) +
      '" height="' + r1(n.h) + '" rx="8"></rect>' +
      '<text class="g-node-name" x="' + r1(n.x) + '" y="' + r1(n.y + 4) + '">' +
      esc(n.nameText || n.name) + '</text>')
    parts.push('</g>')
  })

  body.innerHTML = '<svg class="graph-svg" role="img" aria-label="人物关系蛛网图">' +
    '<g class="graph-vp">' + parts.join('') + '</g></svg>' +
    '<div class="graph-legend">' +
    '<span class="lg"><i class="center"></i>中心：我</span>' +
    '<span class="lg"><i class="ring"></i>圈层：世代（一世最高，越内辈分越大）</span>' +
    '<button type="button" class="lg" data-cat="ancestor"><i class="line ancestor"></i>长辈</button>' +
    '<button type="button" class="lg" data-cat="descendant"><i class="line descendant"></i>晚辈</button>' +
    '<button type="button" class="lg" data-cat="sibling"><i class="line sibling"></i>兄弟姐妹</button>' +
    '<button type="button" class="lg" data-cat="spouse"><i class="line spouse"></i>配偶</button>' +
    '<button type="button" class="lg" data-cat="inlaw"><i class="line inlaw"></i>姻亲/其他关系</button>' +
    '<button type="button" class="lg" data-cat="other"><i class="line other"></i>未连通</button>' +
    '</div>' +
    '<div class="graph-tip" hidden></div>'

  const svg = body.querySelector('svg')
  graphView = {
    g,
    k,
    body,
    vp: body.querySelector('.graph-vp'),
    scale: 1, tx: 0, ty: 0,
    fitScale: 1, minScale: 0.08, maxScale: 4,
    pointers: {}, drag: null, pinch: null,
    moved: false, anim: 0,
  }
  bindGraphEvents(svg)

  // 图例筛选：点一下临时隐藏该类连线
  Array.prototype.forEach.call(body.querySelectorAll('.graph-legend button[data-cat]'), (btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-cat')
      const off = btn.classList.toggle('off')
      svg.classList.toggle('hide-' + cat, off)
    })
  })

  // 悬停显示该边的关系字；点击显示关系详情
  const tip = body.querySelector('.graph-tip')
  Array.prototype.forEach.call(svg.querySelectorAll('.g-edge'), (edge) => {
    const ri = new Set((edge.getAttribute('data-ri') || '').split(/\s+/).filter(Boolean))
    const labels = Array.prototype.filter.call(body.querySelectorAll('.g-edge-label'), (l) => {
      return (l.getAttribute('data-ri') || '').split(/\s+/).some((x) => ri.has(x))
    })
    edge.addEventListener('mouseenter', () => labels.forEach((l) => l.classList.add('show')))
    edge.addEventListener('mouseleave', () => labels.forEach((l) => l.classList.remove('show')))
    edge.addEventListener('click', () => {
      const title = edge.querySelector('title')
      tip.textContent = title ? title.textContent : '关系'
      tip.hidden = false
    })
  })

  fitGraphView(false)

  Array.prototype.forEach.call(svg.querySelectorAll('.g-node'), (gEl) => {
    const id = gEl.getAttribute('data-id')
    const node = g.nodes.filter((n) => n.id === id)[0]
    gEl.addEventListener('click', () => {
      if (graphView && graphView.moved) return
      if (hooks.onNodeClick) hooks.onNodeClick(id, node)
    })
    gEl.addEventListener('mouseenter', () => highlightPath(id, k))
    gEl.addEventListener('mouseleave', clearHighlight)
  })
}

function highlightPath(id, k) {
  clearHighlight()
  const d = data()
  if (!d) return
  const svg = body.querySelector('.graph-svg')
  if (svg) svg.classList.add('focus')
  const want = {}

  // 1) 与该人物直接相连的所有边（含布局推断出的父子线）
  Array.prototype.forEach.call(body.querySelectorAll('.g-edge'), (el) => {
    const a = el.getAttribute('data-a')
    const b = el.getAttribute('data-b')
    if (a === id || b === id) {
      el.classList.add('hl')
      const other = a === id ? b : a
      const nodeEl = other ? body.querySelector('.g-node[data-id="' + other + '"]') : null
      if (nodeEl) nodeEl.classList.add('hl')
      ;(el.getAttribute('data-ri') || '').split(/\s+/).forEach((x) => { if (x) want[x] = true })
    }
  })

  // 2) 到根的祖先链，保留原来的谱系高亮
  const ce = Kinship.computePathEdges(k, d.relations, id)
  if (ce) {
    ce.edges.forEach((ri) => { want[String(ri)] = true })
    Object.keys(ce.nodes).forEach((nid) => {
      const el = body.querySelector('.g-node[data-id="' + nid + '"]')
      if (el) el.classList.add('hl')
    })
  }

  // 3) 对应关系字
  Array.prototype.forEach.call(body.querySelectorAll('.g-edge-label'), (el) => {
    const list = (el.getAttribute('data-ri') || '').split(/\s+/)
    if (list.some((x) => want[x])) el.classList.add('hl')
  })

  // 4) 当前人物
  const self = body.querySelector('.g-node[data-id="' + id + '"]')
  if (self) self.classList.add('hl')
}

function clearHighlight() {
  if (!body) return
  const svg = body.querySelector('.graph-svg')
  if (svg) svg.classList.remove('focus')
  Array.prototype.forEach.call(body.querySelectorAll('.hl'), (el) => {
    el.classList.remove('hl')
  })
}

export function destroyGraph() {
  stopGraphAnim()
  graphView = null
  body = null
}

/** 窗口尺寸变化：保留当前布局，只重新适配视野。 */
export function resizeGraph() {
  if (graphView) fitGraphView(false)
}