<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useData, withBase } from 'vitepress'
import type { DefaultTheme } from 'vitepress/theme'

type ShelfItem = Omit<DefaultTheme.SidebarItem, 'items'> & { modified?: number; items?: ShelfItem[] }
const props = defineProps<{ items: ShelfItem[] }>()
const modifiedTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const { page } = useData()
const search = ref('')
const filter = ref<HTMLInputElement>()
const current = computed(() => '/' + page.value.relativePath.replace(/(?:index)?\.md$/, ''))
const category = computed(() => props.items[0])
const query = computed(() => search.value.trim().toLocaleLowerCase())
const groups = computed(() => (category.value?.items ?? []).map(month => ({
  ...month,
  items: (month.items ?? []).filter(doc => doc.text?.toLocaleLowerCase().includes(query.value))
})).filter(month => month.items.length))
const count = computed(() => groups.value.reduce((sum, month) => sum + month.items.length, 0))

watch(() => category.value?.text, () => { search.value = '' })
function clear() {
  search.value = ''
  filter.value?.focus()
}
</script>

<template>
  <div v-if="category" class="reading-shelf">
    <label class="shelf-search">
      <span aria-hidden="true" class="vpi-search" />
      <input ref="filter" v-model="search" type="search" placeholder="搜索文档" :aria-label="'筛选' + category.text + '标题'">
    </label>
    <header class="shelf-header">
      <a v-if="category.link" :href="withBase(category.link)">{{ category.text }}目录</a>
      <span v-else>{{ category.text }}目录</span>
      <span>{{ count }}</span>
    </header>
    <component v-for="month in groups" :key="month.text" :is="month.text ? 'details' : 'div'" class="shelf-month"
      :open="month.text && (!!query || !month.collapsed || month.items.some(doc => doc.link === current))">
      <summary v-if="month.text">
        <span aria-hidden="true" class="vpi-chevron-right" />
        {{ month.text?.replace(/^(\d{4})-(\d{2})$/, '$1 年 $2 月') }}
        <span class="count">{{ month.items.length }}</span>
      </summary>
      <a v-for="doc in month.items" :key="doc.link" class="shelf-entry"
        :href="withBase(doc.link!)" :aria-current="current === doc.link ? 'page' : undefined">
        {{ doc.text }}
        <time v-if="doc.modified != null" :datetime="new Date(doc.modified).toISOString()">
          更新于 {{ modifiedTime.format(doc.modified) }}
        </time>
      </a>
    </component>
    <div v-if="query && !count" class="shelf-empty" role="status">
      没有找到“{{ search.trim() }}”
      <button type="button" @click="clear">清空筛选</button>
    </div>
  </div>
</template>

<style scoped>
.reading-shelf { padding-bottom: 32px; color: var(--reading-ink); }
.shelf-search, .shelf-header, summary { display: flex; align-items: center; gap: 8px; }
.shelf-search { margin: 0 0 16px; padding: 0 8px; color: var(--reading-muted); }
.shelf-search input { min-width: 0; width: 100%; padding: 4px 8px; font: inherit; font-size: 14px; line-height: 1.6; }
.shelf-search input::placeholder { color: var(--reading-muted); }
.shelf-search input:focus-visible { outline: 1px solid var(--reading-link); outline-offset: 0; }
.shelf-search .vpi-search { width: 16px; height: 16px; }
.shelf-header, summary { padding: 4px 8px; color: var(--reading-muted); font-size: 12px; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; }
.shelf-header { justify-content: space-between; }
.shelf-header a:hover { color: var(--reading-ink); }
.shelf-month { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--reading-line); }
summary { cursor: pointer; list-style: none; border-radius: 4px; }
summary::-webkit-details-marker { display: none; }
summary .count { margin-left: auto; }
summary .vpi-chevron-right { width: 13px; height: 13px; }
details[open] > summary .vpi-chevron-right { transform: rotate(90deg); }
.shelf-entry { position: relative; display: block; padding: 4px 8px 4px 28px; margin-top: 4px; border-radius: 4px; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.shelf-entry:hover, .shelf-entry[aria-current], summary:hover { background: var(--reading-hover); color: var(--reading-ink); }
.shelf-entry[aria-current] { font-weight: 500; }
.shelf-entry time { display: block; color: var(--reading-muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
.shelf-entry:hover::before, .shelf-entry:focus-visible::before { content: '⠿'; position: absolute; left: 8px; color: var(--reading-muted); }
.shelf-empty { margin-top: 16px; padding: 12px; font-size: 14px; border: 1px solid var(--reading-line); border-radius: 4px; overflow-wrap: anywhere; }
.shelf-empty button { display: block; margin-top: 8px; color: var(--reading-link); }
</style>
