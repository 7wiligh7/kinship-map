<template>
  <div class="toast" :class="{ show: store.toast.show }" role="status" aria-live="polite">
    {{ store.toast.text || '-' }}
  </div>
</template>

<script setup>
import { store } from '../workspace/store'
</script>