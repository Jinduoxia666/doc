<script setup lang="ts">
import { useData, withBase } from 'vitepress'
import { useDocLocation } from './useDocLocation'
const { site } = useData()
const { category, entry } = useDocLocation()
</script>

<template>
  <nav v-if="category" class="doc-crumb" aria-label="当前位置">
    <a :href="withBase('/')">{{ site.title }}</a>
    <span aria-hidden="true">/</span>
    <a v-if="category.link" :href="withBase(category.link)">{{ category.text }}</a>
    <span v-else>{{ category.text }}</span>
    <template v-if="entry?.created">
      <span aria-hidden="true">/</span>
      <span>{{ entry.created.slice(0, 7).replace('-', ' 年 ') }} 月</span>
    </template>
  </nav>
</template>

<style scoped>
.doc-crumb { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; font-size: 12px; font-weight: 500; line-height: 1.4; color: var(--reading-muted); }
.doc-crumb a:hover { color: var(--reading-ink); }
</style>
