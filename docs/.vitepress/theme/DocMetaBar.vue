<script setup lang="ts">
import { computed } from 'vue'
import { useData } from 'vitepress'
import { useDocLocation } from './useDocLocation'
import EditButton from './EditButton.vue'
import HistoryButton from './HistoryButton.vue'
import ShareButton from './ShareButton.vue'

const { page } = useData()
const { entry } = useDocLocation()
const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const date = computed(() => page.value.lastUpdated ? dateFormatter.format(page.value.lastUpdated) : entry.value?.created)
</script>

<template>
  <div class="doc-meta-bar">
    <time v-if="date" :datetime="date">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>
      {{ page.lastUpdated ? '更新于' : '创建于' }} {{ date }}
    </time>
    <div class="meta-actions"><EditButton/><HistoryButton/><ShareButton/></div>
  </div>
</template>

<style scoped>
.doc-meta-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 16px 0 0; padding-bottom: 16px; border-bottom: 1px solid var(--reading-line); color: var(--reading-muted); }
time, .meta-actions { display: flex; align-items: center; }
time { gap: 8px; font-size: 12px; line-height: 1.4; font-variant-numeric: tabular-nums; }
.meta-actions { margin-left: auto; gap: 4px; }
.meta-actions :deep(:is(.edit-toggle, .history-toggle, .share-toggle)) { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 4px 8px; border: 0; border-radius: 4px; background: transparent; font-size: 13px; line-height: 1.4; font-weight: 500; color: var(--reading-muted); }
.meta-actions :deep(:is(.edit-toggle, .history-toggle, .share-toggle):hover), .meta-actions :deep(.share-toggle.on) { background: var(--reading-hover); color: var(--reading-ink); }
</style>
