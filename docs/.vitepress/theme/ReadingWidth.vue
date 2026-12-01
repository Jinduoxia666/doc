<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

const key = 'dev-docs-notion-width'
const wide = ref(false)
function apply(value: boolean) {
  wide.value = value
  document.documentElement.classList.toggle('is-wide', value)
}
function toggle() {
  apply(!wide.value)
  try { localStorage.setItem(key, wide.value ? 'wide' : 'standard') } catch { /* Private browsing */ }
}
function sync(event: StorageEvent) {
  if (event.key === key || event.key === null) apply(event.newValue === 'wide')
}
onMounted(() => {
  try { apply(localStorage.getItem(key) === 'wide') } catch { /* Standard width */ }
  window.addEventListener('storage', sync)
})
onUnmounted(() => window.removeEventListener('storage', sync))
</script>

<template>
  <button class="reading-width-toggle" type="button" :aria-pressed="wide" aria-label="宽屏阅读"
    title="切换标准 708px 与 50% 宽屏阅读" @click="toggle">
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
    <span>{{ wide ? '标准 708px' : '宽屏 50%' }}</span>
  </button>
</template>

<style scoped>
.reading-width-toggle { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; padding: 4px 8px; color: var(--reading-muted); font-size: 13px; line-height: 1.4; font-weight: 500; border-radius: 4px; }
.reading-width-toggle:hover, .reading-width-toggle[aria-pressed=true] { background: var(--reading-hover); color: var(--reading-ink); }
@media (max-width: 1100px) { .reading-width-toggle span { display: none; } }
</style>
