<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useData, withBase } from 'vitepress'

// 在线编辑当前文档的 Markdown 源文件。只出现在站内页面；分享页是服务端单独渲染的，没有这个入口，
// 编辑 API 也要求站点登录。
const API = withBase('/__edit/api/doc')
const { page } = useData()
const open = ref(false)
const content = ref('')
const original = ref('')
const hash = ref('')
const busy = ref(false)
const error = ref('')
const saved = ref(false)
const editor = ref<HTMLTextAreaElement>()

const dirty = () => open.value && content.value !== original.value

async function start() {
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    const res = await fetch(`${API}?path=${encodeURIComponent(page.value.relativePath)}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    content.value = original.value = data.content
    hash.value = data.hash
    open.value = true
    await nextTick()
    editor.value?.focus()
  } catch (e) {
    alert(`打开编辑器失败：${(e as Error).message}`)
  } finally {
    busy.value = false
  }
}

async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await fetch(API, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: page.value.relativePath, content: content.value, hash: hash.value }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    hash.value = data.hash
    original.value = content.value
    saved.value = true
    setTimeout(() => (saved.value = false), 1500)
  } catch (e) {
    error.value = `保存失败：${(e as Error).message}`
  } finally {
    busy.value = false
  }
}

function close() {
  if (dirty() && !confirm('有未保存的改动，确定放弃？')) return
  open.value = false
  error.value = ''
}

function onKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault()
    save()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    close()
  } else if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    // Tab 插入两个空格而不是跳出输入框；execCommand 保留浏览器的撤销记录
    e.preventDefault()
    if (!document.execCommand('insertText', false, '  ')) {
      const el = e.target as HTMLTextAreaElement
      el.setRangeText('  ', el.selectionStart, el.selectionEnd, 'end')
      content.value = el.value
    }
  }
}

const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty()) e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
// 编辑时锁住背景滚动
watch(open, (v) => document.documentElement.classList.toggle('doc-editing', v))
watch(() => page.value.relativePath, () => {
  open.value = false
})
</script>

<template>
  <button class="edit-toggle" :disabled="busy && !open" @click="start">
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
    编辑
  </button>
  <Teleport to="body">
    <div v-if="open" class="editor-mask" @keydown="onKeydown">
      <div class="editor" role="dialog" aria-label="编辑文档">
        <header>
          <code class="file">{{ page.relativePath }}</code>
          <span v-if="error" class="err">{{ error }}</span>
          <span v-else-if="saved" class="ok">已保存</span>
          <span v-else-if="content !== original" class="muted">未保存</span>
          <span class="muted keys">⌘/Ctrl+S 保存 · Esc 关闭</span>
          <button class="btn" @click="close">关闭</button>
          <button class="primary" :disabled="busy || content === original" @click="save">保存</button>
        </header>
        <textarea ref="editor" v-model="content" spellcheck="false" autocapitalize="off" autocomplete="off" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
button { font-family: inherit; cursor: pointer; }
.edit-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--vp-c-border);
  border-radius: 8px;
  background: transparent;
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-weight: 600;
}
.edit-toggle:hover { color: var(--vp-c-brand-1); border-color: transparent; background: var(--vp-c-brand-soft); }
.edit-toggle:focus-visible,
.btn:focus-visible,
.primary:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 2px; }
.editor-mask { position: fixed; inset: 0; z-index: 200; display: flex; padding: 24px; background: rgba(0, 0, 0, .45); }
.editor { flex: 1; display: flex; flex-direction: column; max-width: 1100px; margin: 0 auto; min-width: 0; background: var(--vp-c-bg); border: 1px solid var(--vp-c-divider); border-radius: 12px; box-shadow: var(--vp-shadow-4); overflow: hidden; }
header { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--vp-c-divider); font-size: 13px; }
.file { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.muted { color: var(--vp-c-text-2); }
.ok { color: var(--vp-c-brand-1); font-weight: 600; }
.err { color: var(--vp-c-danger-1); }
textarea {
  flex: 1;
  width: 100%;
  padding: 16px 20px;
  border: 0;
  outline: 0;
  resize: none;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font: 14px/1.7 var(--vp-font-family-mono);
  tab-size: 2;
}
.btn, .primary { flex: none; height: 28px; padding: 0 12px; border-radius: 8px; font-size: 13px; font-weight: 600; }
.btn { border: 1px solid var(--vp-c-border); background: transparent; color: var(--vp-c-text-2); }
.btn:hover { color: var(--vp-c-brand-1); border-color: transparent; background: var(--vp-c-brand-soft); }
.primary { border: 0; background: var(--vp-button-brand-bg); color: var(--vp-button-brand-text); }
.primary:hover { background: var(--vp-button-brand-hover-bg); color: var(--vp-button-brand-hover-text); }
.primary:active { background: var(--vp-button-brand-bg); color: var(--vp-button-brand-text); }
button:disabled { opacity: .5; cursor: not-allowed; }
@media (max-width: 640px) {
  .editor-mask { padding: 0; }
  .editor { border-radius: 0; border: 0; }
  .keys { display: none; }
}
</style>
