<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { structuredPatch } from 'diff'
import { useData, withBase } from 'vitepress'

type Version = { id: string, time: number, source: string }
const { page } = useData()
const api = withBase('/__edit/api/history')
const dialog = ref<HTMLDialogElement>()
const versions = ref<Version[]>([])
const selected = ref('')
const options = computed(() => versions.value.map((v, i) => ({
  id: v.id,
  label: `#${versions.value.length - i} · ${new Date(v.time).toLocaleString('zh-CN', { hour12: false })} · ${v.source}`,
})))
const comparing = ref(false)
const baseline = ref('')
const hunks = shallowRef<ReturnType<typeof structuredPatch>['hunks']>([])
const content = ref('')
const loading = ref(false)
const error = ref('')
let request: AbortController | undefined

async function load(list = false) {
  request?.abort()
  const controller = new AbortController()
  request = controller
  const docPath = page.value.relativePath
  async function fetchHistory(id?: string) {
    const params = new URLSearchParams({ path: docPath })
    if (id) params.set('version', id)
    const res = await fetch(`${api}?${params}`, { signal: controller.signal })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`)
    return res.json()
  }

  loading.value = true
  error.value = ''
  try {
    if (list) {
      const data = await fetchHistory()
      if (controller.signal.aborted) return
      versions.value = data.versions
      selected.value = versions.value[0]?.id || ''
      if (!selected.value) return
    }
    if (comparing.value) {
      const [from, to] = await Promise.all([fetchHistory(baseline.value), fetchHistory(selected.value)])
      if (controller.signal.aborted) return
      const patch = structuredPatch('', '', from.content, to.content, undefined, undefined, { context: 3, timeout: 800 })
      if (!patch) throw new Error('这两版改动过大，请选取更接近的版本对比。')
      hunks.value = patch.hunks
    } else {
      const data = await fetchHistory(selected.value)
      if (!controller.signal.aborted) content.value = data.content
    }
  } catch (e) {
    if (!controller.signal.aborted) error.value = `读取失败：${(e as Error).message}`
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}

function toggleCompare() {
  comparing.value = !comparing.value
  if (comparing.value) {
    const index = versions.value.findIndex(v => v.id === selected.value)
    if (index === versions.value.length - 1) {
      baseline.value = selected.value
      selected.value = versions.value[index - 1].id
    } else {
      baseline.value = versions.value[index + 1].id
    }
  }
  load()
}

function open() {
  comparing.value = false
  versions.value = []
  selected.value = ''
  dialog.value?.showModal()
  load(true)
}
watch(() => page.value.relativePath, () => dialog.value?.close())
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <button class="history-toggle" title="查看历史版本" @click="open">
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l4 2"/></svg>
    历史
  </button>
  <Teleport to="body">
    <dialog ref="dialog" aria-labelledby="history-title" @close="request?.abort()">
      <header>
        <h2 id="history-title">历史版本</h2>
        <button v-if="versions.length > 1" :aria-pressed="comparing" @click="toggleCompare">
          {{ comparing ? '查看正文' : '对比版本' }}
        </button>
        <button @click="dialog?.close()">关闭</button>
      </header>
      <p class="path">{{ page.relativePath }}</p>
      <div v-if="versions.length" class="selectors">
        <label v-if="comparing">
          基准版本
          <select v-model="baseline" @change="load()">
            <option v-for="v in options" :key="v.id" :value="v.id">{{ v.label }}</option>
          </select>
        </label>
        <label>
          <span v-if="comparing">目标版本</span>
          <select v-model="selected" :aria-label="comparing ? '目标版本' : '选择历史版本'" @change="load()">
            <option v-for="v in options" :key="v.id" :value="v.id">{{ v.label }}</option>
          </select>
        </label>
      </div>
      <p v-if="loading" role="status">正在读取版本…</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!versions.length">这篇文档还没有历史版本。</p>
      <template v-else-if="comparing">
        <p v-if="!hunks.length" role="status">两个版本的正文相同。</p>
        <div v-else class="diff" tabindex="0" role="region" aria-label="版本差异">
          <section v-for="hunk in hunks" :key="hunk.oldStart">
            <h3>基准第 {{ hunk.oldStart }} 行 · 目标第 {{ hunk.newStart }} 行</h3>
            <div v-for="(line, index) in hunk.lines" :key="index" class="line"
              :class="{ added: line.startsWith('+'), removed: line.startsWith('-') }">{{ line.startsWith('\\') ? '⤷ 文件末尾无换行' : line }}</div>
          </section>
        </div>
      </template>
      <pre v-else tabindex="0" aria-label="该版本的 Markdown 正文">{{ content }}</pre>
    </dialog>
  </Teleport>
</template>

<style scoped>
button, select { font: inherit; font-size: 13px; color: var(--vp-c-text-2); background: var(--vp-c-bg); border: 1px solid var(--vp-c-border); border-radius: 8px; padding: 0 12px; height: 32px; cursor: pointer; }
button { font-weight: 600; }
button:hover { color: var(--vp-c-brand-1); background: var(--vp-c-brand-soft); }
dialog[open] { position: fixed; inset: 0; display: flex; flex-direction: column; gap: 12px; width: min(900px, 94vw); max-height: 86vh; margin: auto; padding: 20px; border: 1px solid var(--vp-c-divider); border-radius: 12px; background: var(--vp-c-bg); color: var(--vp-c-text-1); }
dialog::backdrop { background: rgba(0, 0, 0, .45); }
header { display: flex; gap: 8px; align-items: center; }
h2 { margin-right: auto; font-weight: 600; }
.path { font-size: 13px; color: var(--vp-c-text-2); overflow-wrap: anywhere; }
select { flex-shrink: 0; appearance: auto; }
.selectors { display: flex; flex-wrap: wrap; gap: 8px; }
label { flex: 1 1 255px; min-width: 0; display: grid; gap: 4px; font-size: 13px; }
select { width: 100%; }
.diff { overflow: auto; }
.diff h3 { padding: 4px 10px; background: var(--vp-c-bg-soft); font-size: 13px; color: var(--vp-c-text-2); }
.line { padding: 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; font: 14px/1.65 var(--vp-font-family-mono); }
.added { background: var(--vp-c-green-soft); }
.removed { background: var(--vp-c-red-soft); }
pre { overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 14px; border-radius: 6px; background: var(--vp-c-bg-soft); font: 14px/1.65 var(--vp-font-family-mono); }
</style>
