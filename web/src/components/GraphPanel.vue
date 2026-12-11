<template>
  <div ref="panelEl" class="graph-panel show">
    <div class="graph-header">
      <span class="graph-title">人物关系图</span>
      <button
        type="button"
        class="graph-fill ro-edit"
        title="按每个人的称谓自动反推关系边（只新增，不改动已有关系）；同辈按名字前的排行定长幼与左右顺序"
        @click="$emit('autofill')"
      >补齐关系网</button>
      <span class="graph-hint">蛛网式：中心是我 · 圈层按世代（一世最高，越内辈分越大） · 拖动平移 / 滚轮缩放 / 双击放大 · 点击定位</span>
      <button type="button" class="close-btn" aria-label="关闭关系图" @click="$emit('close')">×</button>
    </div>
    <div ref="bodyEl" class="graph-body"></div>
    <div class="graph-zoom" role="group" aria-label="关系图缩放">
      <button type="button" data-gzoom="in" aria-label="放大" @click="zoom('in')">＋</button>
      <button type="button" data-gzoom="out" aria-label="缩小" @click="zoom('out')">－</button>
      <button type="button" data-gzoom="fit" aria-label="适应窗口" @click="zoom('fit')">⤢</button>
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { renderGraph, destroyGraph, zoomGraph } from '../workspace/graph'
import { store } from '../workspace/store'

const emit = defineEmits(['close', 'autofill', 'node'])
const bodyEl = ref(null)
const panelEl = ref(null)

function render() {
  if (!bodyEl.value) return
  renderGraph(bodyEl.value, {
    getData: () => store.data,
    onNodeClick: (id, node) => emit('node', id, node),
  })
}

function zoom(dir) {
  zoomGraph(dir)
}

onMounted(() => {
  render()
  window.addEventListener('resize', onResize)
})

function onResize() {
  if (!bodyEl.value) return
  render()
}

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  destroyGraph()
})

watch(() => store.data, () => {
  if (bodyEl.value && bodyEl.value.querySelector('svg')) render()
}, { deep: true })
</script>