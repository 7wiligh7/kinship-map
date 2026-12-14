<template>
  <div class="dialog" :class="{ show: !!dialog }" role="dialog" aria-modal="true">
    <div v-if="dialog" class="dialog-box">
      <div class="dialog-title">{{ dialog.title }}</div>
      <div class="dialog-body">
        <div v-if="dialog.message" class="dialog-note" style="white-space: pre-line">{{ dialog.message }}</div>
        <div v-if="dialog.input" class="form-group">
          <label v-if="dialog.input.label" class="label">{{ dialog.input.label }}</label>
          <input
            v-model="inputValue"
            class="input"
            :placeholder="dialog.input.placeholder || ''"
            :maxlength="dialog.input.maxlength || 60"
            @keyup.enter="clickFirst()"
          />
        </div>
        <div v-if="dialog.select" class="form-group">
          <label v-if="dialog.select.label" class="label">{{ dialog.select.label }}</label>
          <select v-model="selectValue" class="input">
            <option v-for="o in dialog.select.options" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>
      </div>
      <div class="dialog-buttons">
        <button
          v-for="(b, i) in dialog.buttons"
          :key="i"
          type="button"
          :class="b.cls || 'btn-cancel'"
          @click="run(b)"
        >{{ b.label }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { hideDialog, store } from '../workspace/store'

const dialog = computed(() => store.dialog)
const inputValue = ref('')
const selectValue = ref('')

watch(() => store.dialog, (d) => {
  if (!d) return
  inputValue.value = d.input ? (d.input.value || '') : ''
  selectValue.value = d.select ? (d.select.value || (d.select.options[0] && d.select.options[0].value) || '') : ''
}, { immediate: true })

function run(b) {
  const values = { input: inputValue.value, select: selectValue.value }
  hideDialog()
  if (b.onClick) b.onClick(values)
}

function clickFirst() {
  if (!store.dialog) return
  const btn = store.dialog.buttons.find((b) => b.cls === 'btn-confirm') || store.dialog.buttons[0]
  if (btn) run(btn)
}
</script>