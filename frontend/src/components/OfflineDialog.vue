<template>
  <div class="dialog show" role="dialog" aria-modal="true">
    <div class="dialog-box">
      <div class="dialog-title">{{ phase === 'downloading' ? '正在缓存离线图' : '缓存本区离线图' }}</div>
      <div class="dialog-body">
        <template v-if="phase === 'ready'">
          <div class="dialog-note">
            区域：<b>{{ plan.region.name }}</b><br />
            范围：{{ plan.firstZ }} ~ {{ plan.lastZ }} 级，共 <b>{{ plan.total }}</b> 片，约 <b>{{ plan.mb.toFixed(1) }} MB</b><br />
            <template v-if="plan.lastZ < maxZoom">
              更高层级（{{ plan.lastZ + 1 }} ~ {{ maxZoom }}）仍会联网加载。<br />
            </template>
            <template v-else>整区在你的缩放范围内都能离线看。<br /></template>
            下载后进入这个区域 0 次网络请求，断网也能用。
          </div>
        </template>

        <template v-else-if="phase === 'downloading'">
          <div class="offline-prog">
            已下载 {{ progress.done }} / {{ progress.total }}（约 {{ mb }} MB）
            <template v-if="progress.failed">　失败 {{ progress.failed }}</template>
          </div>
          <div class="offline-bar"><i :style="{ width: percent + '%' }"></i></div>
          <div class="dialog-note" style="margin-top: 8px">可以关掉这个窗口去别处，下载会继续。</div>
        </template>

        <template v-else>
          <div class="dialog-note">
            离线图已缓存：{{ okCount }} 片，约 {{ mb }} MB
            <template v-if="progress.failed">（{{ progress.failed }} 片失败，可再点一次补齐）</template>
          </div>
        </template>
      </div>
      <div class="dialog-buttons">
        <template v-if="phase === 'ready'">
          <button type="button" class="btn-cancel" @click="$emit('close')">取消</button>
          <button type="button" class="btn-confirm" @click="start">开始下载</button>
        </template>
        <template v-else-if="phase === 'downloading'">
          <button type="button" class="btn-cancel" @click="stop">停止</button>
        </template>
        <template v-else>
          <button type="button" class="btn-confirm" @click="$emit('close')">关闭</button>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { downloadOffline } from '../workspace/map'
import { toast } from '../workspace/store'

const props = defineProps({
  plan: { type: Object, required: true },
})
const emit = defineEmits(['close'])

const phase = ref('ready')
const progress = ref({ done: 0, total: props.plan.total, failed: 0, bytes: 0 })
const cancelled = ref(false)
const maxZoom = (typeof CONFIG !== 'undefined' && CONFIG.MAX_ZOOM) || 18

const percent = computed(() => {
  if (!progress.value.total) return 0
  return Math.round(progress.value.done / progress.value.total * 100)
})
const mb = computed(() => (progress.value.bytes / 1048576).toFixed(1))
const okCount = computed(() => progress.value.done - progress.value.failed)

function start() {
  phase.value = 'downloading'
  cancelled.value = false
  downloadOffline(props.plan, {
    onProgress: (p) => { progress.value = p },
    isCancelled: () => cancelled.value,
  }).then((res) => {
    progress.value = res
    if (cancelled.value) return
    phase.value = 'done'
    toast('离线图已缓存：' + (res.done - res.failed) + ' 片，约 ' + (res.bytes / 1048576).toFixed(1) + ' MB' +
      (res.failed ? '（' + res.failed + ' 片失败，可再点一次补齐）' : ''), 5000)
  })
}

function stop() {
  cancelled.value = true
  emit('close')
  toast('已停止，已下载的部分仍然可用')
}
</script>