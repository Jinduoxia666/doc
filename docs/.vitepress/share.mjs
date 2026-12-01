// 文档分享（Vite 插件，挂在文档站自身的 dev / preview 服务上）：每篇文档一个固定随机密码，凭密码只能查看该篇文档。
//   - 分享页：<origin><base>/s/<id>，凭该篇的分享密码访问，不需要站点登录
//   - 管理 API：<base>/__share/api/*，需站点登录或本机访问
// 分享页只渲染被分享的那一篇 Markdown，不暴露站点前端资源和搜索索引。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { listHistory, readVersion, saveWithHistory } from './history.mjs'
import { readingMarkdown } from './reading-markdown.mjs'
import { createMarkdownRenderer } from 'vitepress'
import { SESSION_COOKIE, checkPassword, clearSessionCookie, hasPassword, isLoggedIn, sessionCookie } from './auth.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DOCS = path.join(ROOT, 'docs')
const STORE = path.join(ROOT, '.shares.json')
// 本机部署配置 site.json（已 gitignore，参考 site.example.json）：前缀、分享域名等不进仓库
const SITE = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'site.json'), 'utf-8'))
  } catch {
    return {}
  }
})()
// 分享链接对外使用的域名（外部 nginx 反代到本机）；不配置时用当前访问的域名
const SHARE_ORIGIN = SITE.origin?.replace(/\/+$/, '')
// 整站挂在前缀下（VitePress base），同一域名可按前缀分给不同的人反代到各自主机
export const BASE = SITE.base || '/dp'
if (!/^\/[a-z0-9-]+$/.test(BASE)) throw new Error(`site.json 的 base 格式应为 /xxx（小写字母、数字、-），当前：${BASE}`)
// 访问模式（Host 头可伪造，所以免登录还要求连接来自本机）：
//   local —— 本机直接访问 localhost：完整站点，免登录（本地开发）
//   login —— 其他一切（外部 nginx、局域网直连）：需要登录
// 分享页 /s/<id> 在任何模式下都只凭该文档的分享密码访问，不需要登录。
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
function accessMode(req) {
  const hostname = (req.headers.host || '').replace(/:\d+$/, '')
  return LOOPBACK.has(req.socket.remoteAddress) && LOCAL_HOSTS.has(hostname) ? 'local' : 'login'
}

function isHttps(req) {
  // 外部反代用 X-Original-Proto 告知访客实际协议（http 页面上浏览器不接受 Secure cookie）
  const proto = req.headers['x-original-proto'] || (req.headers['cf-visitor']?.includes('https') ? 'https' : req.headers['x-forwarded-proto'])
  return proto === 'https'
}

function clientIp(req) {
  // 经外部 nginx 反代时，cf-connecting-ip 是反代服务器的 IP，再拼上它转来的访客 IP
  return `${req.headers['cf-connecting-ip'] || req.socket.remoteAddress}|${req.headers['x-real-ip'] || ''}`
}
const COOKIE_DAYS = 30
const MAX_FAILS = 10 // 每个 IP 每篇文档 10 分钟内最多输错次数
const FAIL_WINDOW = 10 * 60 * 1000

// ---------- 存储 ----------

function load() {
  try {
    return JSON.parse(fs.readFileSync(STORE, 'utf-8'))
  } catch {
    const init = { secret: crypto.randomBytes(32).toString('hex'), shares: {} }
    save(init)
    return init
  }
}

function save(data) {
  const tmp = `${STORE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, STORE)
}

const PW_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789' // 去掉易混淆的 i l o 0 1
function randomPassword(len = 8) {
  const bytes = crypto.randomBytes(len)
  return Array.from(bytes, (b) => PW_CHARS[b % PW_CHARS.length]).join('')
}

function findById(data, id) {
  for (const [docPath, s] of Object.entries(data.shares)) if (s.id === id) return { docPath, ...s }
  return null
}

function requestOrigin(req) {
  return `${isHttps(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`
}

function shareInfo(req, docPath, s) {
  const origin = SHARE_ORIGIN || requestOrigin(req)
  return { shared: true, path: docPath, id: s.id, password: s.password, public: !!s.public, url: `${origin}${BASE}/s/${s.id}`, createdAt: s.createdAt }
}

// 只允许 docs 目录内已存在的 .md 文件
function resolveDoc(docPath) {
  if (typeof docPath !== 'string' || !docPath.endsWith('.md')) return null
  const abs = path.resolve(DOCS, docPath)
  if (!abs.startsWith(DOCS + path.sep) || abs.includes(`${path.sep}.vitepress${path.sep}`)) return null
  return fs.existsSync(abs) ? abs : null
}

// ---------- 鉴权 ----------

function sign(secret, id, password) {
  return crypto.createHmac('sha256', secret).update(`${id}:${password}`).digest('base64url')
}

function safeEqual(a, b) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, v.join('=')]),
  )
}

const fails = new Map()
function tooManyFails(key) {
  const now = Date.now()
  const list = (fails.get(key) || []).filter((t) => now - t < FAIL_WINDOW)
  fails.set(key, list)
  return list.length >= MAX_FAILS
}

// ---------- 渲染 ----------

let mdPromise
function renderer() {
  mdPromise ??= createMarkdownRenderer(DOCS, { config: readingMarkdown }, `${BASE}/`)
  return mdPromise
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// 分享页的访客没有站点登录态，拿不到 public 下的静态资源，把文档引用的图片内联成 data URI
const PUBLIC = path.join(DOCS, 'public')
const IMAGE_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const MAX_INLINE_IMAGE = 2 * 1024 * 1024

function inlineImages(html) {
  return html.replace(/(<img\b[^>]*?\bsrc=")([^"]+)(")/g, (all, pre, src, post) => {
    if (!src.startsWith('/')) return all
    const rel = decodeURIComponent((src.startsWith(`${BASE}/`) ? src.slice(BASE.length) : src).split(/[?#]/)[0])
    const abs = path.resolve(PUBLIC, `.${rel}`)
    const type = IMAGE_TYPES[path.extname(abs).toLowerCase()]
    if (!type || !abs.startsWith(PUBLIC + path.sep) || !fs.existsSync(abs)) return all
    const buf = fs.readFileSync(abs)
    if (buf.length > MAX_INLINE_IMAGE) return all
    return `${pre}data:${type};base64,${buf.toString('base64')}${post}`
  })
}

// 按页面设置的标题范围生成本页目录（标题文本已是转义后的 HTML）
function buildToc(html, [first, last] = [2, 3]) {
  const items = []
  for (const m of html.matchAll(/<h([1-6]) id="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g)) {
    const level = Number(m[1])
    if (level < first || level > last) continue
    const text = m[3].replace(/<a class="header-anchor"[\s\S]*?<\/a>/g, '').replace(/<[^>]+>/g, '').trim()
    if (text) items.push({ level, id: m[2], text })
  }
  return items
}

// ```mermaid 代码块先换成占位段落，渲染后再替换成待前端绘制的容器（源码放 data-code）
const MERMAID_FENCE = /^```mermaid\r?\n([\s\S]*?)^```[ \t]*$/gm
const MERMAID_JS = path.join(ROOT, 'node_modules/mermaid/dist/mermaid.min.js')

function extractMermaid(body) {
  const blocks = []
  const text = body.replace(MERMAID_FENCE, (_, code) => `MERMAIDBLOCK${blocks.push(code) - 1}\n`)
  return { text, blocks }
}

function restoreMermaid(html, blocks) {
  return html.replace(/<p>MERMAIDBLOCK(\d+)<\/p>/g, (_, i) => `<div class="mermaid-block" data-code="${encodeURIComponent(blocks[i])}"></div>`)
}

async function renderDoc(abs) {
  const raw = fs.readFileSync(abs, 'utf-8')
  const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  const body = raw.slice(frontmatter?.[0].length || 0)
  const range = frontmatter?.[1].match(/^outline:[ \t]*\[[ \t]*([1-6])[ \t]*,[ \t]*([1-6])[ \t]*\][ \t]*\r?$/m)
  const outline = range && range[1] <= range[2] ? [Number(range[1]), Number(range[2])] : undefined
  const fmTitle = raw.match(/^---\r?\n[\s\S]*?^title:\s*['"]?(.+?)['"]?\s*$/m)?.[1]
  const title = fmTitle || body.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(abs, '.md')
  const md = await renderer()
  const { text, blocks } = extractMermaid(body)
  const html = restoreMermaid(inlineImages(md.render(text, { path: abs, relativePath: path.relative(DOCS, abs), cleanUrls: true })), blocks)
  const updated = fs.statSync(abs).mtime.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  return { title, html, updated, toc: buildToc(html, outline), mermaid: blocks.length > 0 }
}

function page(title, content) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<link rel="icon" href="${BASE}/favicon.svg" type="image/svg+xml">
${readingPreferences()}
<style>${fs.readFileSync(path.join(DOCS, '.vitepress/reading.css'), 'utf8')}\n${CSS}</style>
</head>
<body>${content}</body>
</html>`
}

// 登录页和只读页共用纸面配色；在绘制前恢复与主站相同的偏好。
function readingPreferences() {
  return `<script>
(() => {
  const root = document.documentElement
  const media = matchMedia('(prefers-color-scheme: dark)')
  const themeKey = 'vitepress-theme-appearance'
  const widthKey = 'dev-docs-notion-width'
  function read(key) { try { return localStorage.getItem(key) } catch { return null } }
  function save(key, value) { try { localStorage.setItem(key, value) } catch {} }
  let theme = read(themeKey)
  let wide = read(widthKey) === 'wide'
  function apply() {
    const dark = theme === 'dark' || (theme !== 'light' && media.matches)
    const changed = root.classList.contains('dark') !== dark
    root.classList.toggle('dark', dark)
    root.classList.toggle('is-wide', wide)
    const themeButton = document.getElementById('theme-toggle')
    const widthButton = document.getElementById('width-toggle')
    if (themeButton) themeButton.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式')
    if (widthButton) {
      widthButton.setAttribute('aria-pressed', String(wide))
      widthButton.querySelector('span').textContent = wide ? '标准 708px' : '宽屏 50%'
    }
    if (changed) window.dispatchEvent(new Event('reading-theme-change'))
  }
  apply()
  media.addEventListener('change', apply)
  window.addEventListener('storage', event => {
    if (event.key && event.key !== themeKey && event.key !== widthKey) return
    theme = read(themeKey)
    wide = read(widthKey) === 'wide'
    apply()
  })
  document.addEventListener('DOMContentLoaded', () => {
    apply()
    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      theme = root.classList.contains('dark') ? 'light' : 'dark'
      save(themeKey, theme)
      apply()
    })
    document.getElementById('width-toggle')?.addEventListener('click', () => {
      wide = !wide
      save(widthKey, wide ? 'wide' : 'standard')
      apply()
    })
  })
})()
</script>`
}

function loginPage(title, error) {
  return page(
    `访问受保护的文档`,
    `<main class="login">
  <img src="${BASE}/favicon.svg" alt="" width="48" height="48">
  <h1>${esc(title)}</h1>
  <p class="muted">这篇文档需要访问密码</p>
  <form method="post">
    <input name="password" type="password" placeholder="请输入访问密码" autocomplete="off" autofocus required>
    <button type="submit">访问</button>
  </form>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
</main>`,
  )
}

// 分享页访客拿不到站点前端资源，mermaid 走免登录的 /__share/mermaid.min.js
function mermaidScript() {
  return `<script src="${BASE}/__share/mermaid.min.js"></script>
<script>
(() => {
  let rendering = 0
  async function draw() {
    const version = ++rendering
    const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'default'
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme })
    let n = 0
    for (const el of document.querySelectorAll('.mermaid-block[data-code]')) {
      try {
        const result = await mermaid.render('mermaid-' + version + '-' + n++, decodeURIComponent(el.dataset.code))
        if (version !== rendering) return
        el.innerHTML = result.svg
      } catch (e) {
        if (version !== rendering) return
        el.textContent = String(e)
      }
    }
  }
  draw()
  window.addEventListener('reading-theme-change', draw)
})()
</script>`
}

function tocTree(items) {
  const root = []
  const parents = []
  for (const item of items) {
    while (parents.length && parents.at(-1).level >= item.level) parents.pop()
    const children = parents.at(-1)?.children ?? root
    const node = { ...item, children: [] }
    children.push(node)
    parents.push(node)
  }
  return root
}

function tocList(nodes, nested) {
  const lis = nodes.map((n) => `<li><a class="outline-link" href="#${n.id}">${n.text}</a>${n.children?.length ? tocList(n.children, true) : ''}</li>`).join('')
  return `<ul class="${nested ? 'nested' : 'root'}">${lis}</ul>`
}

function outlineScript() {
  return `<script>
(() => {
  const nav = document.querySelector('.toc')
  if (!nav) return
  const heads = [...nav.querySelectorAll('a.outline-link')].flatMap((a) => {
    const el = document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)))
    return el ? [{ a, el }] : []
  })
  let prev = null
  const activate = (a) => {
    if (prev === a) return
    if (prev) prev.removeAttribute('aria-current')
    prev = a
    if (a) a.setAttribute('aria-current', 'location')
  }
  const tick = () => {
    const y = window.scrollY
    const atBottom = Math.abs(y + innerHeight - document.body.offsetHeight) < 1
    if (y < 1 || !heads.length) return activate(null)
    if (atBottom) return activate(heads[heads.length - 1].a)
    let active = null
    for (const h of heads) {
      if (h.el.getBoundingClientRect().top > 72) break
      active = h.a
    }
    activate(active)
  }
  tick()
  window.addEventListener('scroll', tick, { passive: true })
  window.addEventListener('resize', tick)
  document.querySelector('.toc-m').addEventListener('click', event => {
    if (event.target.closest('a')) event.currentTarget.open = false
  })
})()
</script>`
}

function docPage({ title, html, updated, toc, mermaid }) {
  const tree = tocTree(toc)
  const list = tocList(tree, false)
  const nav = toc.length >= 2
    ? `<details class="toc-m"><summary>本页目录</summary>${list}</details>`
    : ''
  const aside = toc.length >= 2
    ? `<nav class="toc" aria-labelledby="doc-outline-aria-label"><div class="outline-title" id="doc-outline-aria-label">本页目录</div>${list}</nav>`
    : ''
  // 保留 Markdown 的标题及首段导语，元信息放在它们之后；没有一级标题时补上文档标题。
  if (!/<h1\b/.test(html)) html = `<h1>${esc(title)}</h1>\n${html}`
  const intro = html.match(/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>(?:\s*<p>[\s\S]*?<\/p>)?/)?.[0] || ''
  const meta = `<div class="meta"><time datetime="${updated}">${icon('clock')} 更新于 ${updated}</time></div>`
  const controls = `<div class="controls"><button type="button" id="width-toggle" title="切换正文宽度" aria-pressed="false">${icon('expand')}<span>宽屏 50%</span></button>
<button type="button" id="theme-toggle" title="切换明暗主题" aria-label="切换深色模式">${icon('moon')}${icon('sun')}</button></div>`
  return page(
    title,
    `<header class="bar"><div class="brand">${icon('doc')}<strong>开发文档</strong><span class="tag">只读分享</span></div>${controls}</header>
<div class="layout"><main class="doc">${intro}${meta}${nav}${html.slice(intro.length)}</main>${aside}</div>${toc.length >= 2 ? outlineScript() : ''}${mermaid ? mermaidScript() : ''}`,
  )
}

function icon(name) {
  const paths = {
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h8"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
  }
  return `<svg class="icon ${name}-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`
}

// ---------- HTTP ----------

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...headers })
  res.end(body)
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' })
}

function readBody(req, limit = 1e5) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      data += c
      if (data.length > limit) req.destroy()
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

async function handleApi(req, res, url) {
  const data = load()
  const route = url.pathname.slice(BASE.length).replace(/^\/__share\/api/, '')
  const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : {}
  const docPath = url.searchParams.get('path') || body.path
  if (route === '/shares' && req.method === 'GET' && !docPath) {
    return json(res, 200, Object.entries(data.shares).map(([p, s]) => shareInfo(req, p, s)))
  }
  if (!resolveDoc(docPath)) return json(res, 404, { error: '文档不存在' })
  const existing = data.shares[docPath]

  if (route === '/shares' && req.method === 'GET') {
    return json(res, 200, existing ? shareInfo(req, docPath, existing) : { shared: false, path: docPath })
  }
  if (route === '/shares' && req.method === 'POST') {
    if (!existing) {
      data.shares[docPath] = { id: crypto.randomBytes(6).toString('base64url'), password: randomPassword(), createdAt: new Date().toISOString() }
      save(data)
    }
    return json(res, 200, shareInfo(req, docPath, data.shares[docPath]))
  }
  if (route === '/shares/reset' && req.method === 'POST') {
    if (!existing) return json(res, 404, { error: '尚未分享' })
    existing.password = randomPassword()
    save(data)
    return json(res, 200, shareInfo(req, docPath, existing))
  }
  // 公开分享：拿到链接即可查看，不用输密码（如给同事看的工具使用说明）
  if (route === '/shares/public' && req.method === 'POST') {
    if (!existing) return json(res, 404, { error: '尚未分享' })
    existing.public = !!body.public
    save(data)
    return json(res, 200, shareInfo(req, docPath, existing))
  }
  if (route === '/shares' && req.method === 'DELETE') {
    delete data.shares[docPath]
    save(data)
    return json(res, 200, { shared: false, path: docPath })
  }
  return json(res, 404, { error: 'not found' })
}

// ---------- 在线编辑 ----------
// 只挂在需要站点登录（或本机访问）的路由下；分享页是服务端单独渲染的静态 HTML，不含编辑入口，也调不到这个 API。
// 线上站点跑在 mini-100，本机同步用 rsync --delete 覆盖它，所以网页保存时把文档路径和修改前的哈希
// 记到 .web-edits.tsv（不参与同步），sync-mini.sh 推送前先按这份记录把网页改动拉回本机。
const EDIT_LOG = path.join(ROOT, '.web-edits.tsv')
const EDIT_TMP = path.join(ROOT, '.web-edits.tmp')
const MAX_DOC_SIZE = 5 * 1024 * 1024
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function recordWebEdit(docPath, baseHash) {
  let lines = []
  try {
    lines = fs.readFileSync(EDIT_LOG, 'utf-8').split('\n').filter(Boolean)
  } catch {}
  // 同一篇多次保存只保留第一次的基准哈希（即上次同步推送过来的版本）
  if (lines.some((l) => l.split('\t')[0] === docPath)) return
  lines.push(`${docPath}\t${baseHash}`)
  fs.writeFileSync(EDIT_TMP, `${lines.join('\n')}\n`)
  fs.renameSync(EDIT_TMP, EDIT_LOG)
}

async function handleEditApi(req, res, url) {
  const route = url.pathname.slice(BASE.length)
  if (route === '/__edit/api/history') {
    if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
    const abs = resolveDoc(url.searchParams.get('path'))
    if (!abs) return json(res, 404, { error: '文档不存在' })
    const docPath = path.relative(DOCS, abs)
    const id = url.searchParams.get('version')
    if (id === null) return json(res, 200, { versions: await listHistory(ROOT, docPath) })
    const content = await readVersion(ROOT, docPath, id)
    return content === null ? json(res, 404, { error: '版本不存在' }) : json(res, 200, { content })
  }
  if (route !== '/__edit/api/doc') return json(res, 404, { error: 'not found' })
  if (req.method === 'GET') {
    const docPath = url.searchParams.get('path')
    const abs = resolveDoc(docPath)
    if (!abs) return json(res, 404, { error: '文档不存在' })
    const buf = fs.readFileSync(abs)
    return json(res, 200, { path: docPath, content: buf.toString('utf-8'), hash: sha256(buf) })
  }
  if (req.method !== 'PUT') return json(res, 405, { error: 'method not allowed' })
  // 只收 JSON：普通表单无法跨站构造，配合 SameSite=Lax 防 CSRF
  if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: '需要 JSON' })
  const raw = await readBody(req, MAX_DOC_SIZE + 1e4)
  const { path: docPath, content, hash } = JSON.parse(raw || '{}')
  const abs = resolveDoc(docPath)
  if (!abs) return json(res, 404, { error: '文档不存在' })
  if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_DOC_SIZE) return json(res, 400, { error: '内容无效或过大' })
  const current = fs.readFileSync(abs)
  const currentHash = sha256(current)
  // 打开编辑器后文件被别处改过（同步、另一个标签页），拒绝覆盖
  if (hash !== currentHash) return json(res, 409, { error: '文档已被其他地方修改，请复制你的改动后重新打开编辑器', hash: currentHash })
  const next = Buffer.from(content, 'utf-8')
  const nextHash = sha256(next)
  if (nextHash === currentHash) return json(res, 200, { path: docPath, hash: nextHash, changed: false })
  // 先写到 docs 外再改名，避免写一半被 VitePress 读到
  const relative = path.relative(DOCS, abs)
  saveWithHistory(ROOT, relative, current, currentHash, next, nextHash, () => {
    recordWebEdit(relative, currentHash)
    fs.writeFileSync(EDIT_TMP, next)
    fs.renameSync(EDIT_TMP, abs)
  })
  return json(res, 200, { path: docPath, hash: nextHash, changed: true })
}

async function handleShare(req, res, id) {
  const data = load()
  const share = findById(data, id)
  const abs = share && resolveDoc(share.docPath)
  if (!abs) return send(res, 404, page('链接无效', '<main class="login"><h1>链接无效</h1><p class="muted">分享已取消或文档不存在</p></main>'))

  const cookieName = `share_${id}`
  const token = sign(data.secret, id, share.password)
  const doc = await renderDoc(abs)
  const { title } = doc

  if (share.public) return req.method === 'POST' ? send(res, 303, '', { Location: `${BASE}/s/${id}` }) : send(res, 200, docPage(doc))

  if (req.method === 'POST') {
    const key = `${clientIp(req)}|${id}`
    if (tooManyFails(key)) return send(res, 429, loginPage(title, '尝试次数过多，请 10 分钟后再试'))
    const password = new URLSearchParams(await readBody(req)).get('password')?.trim() || ''
    if (!safeEqual(password, share.password)) {
      fails.get(key).push(Date.now())
      return send(res, 401, loginPage(title, '密码错误'))
    }
    const secure = isHttps(req) ? '; Secure' : ''
    return send(res, 303, '', {
      Location: `${BASE}/s/${id}`,
      'Set-Cookie': `${cookieName}=${token}; Path=${BASE}/s/${id}; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; SameSite=Lax${secure}`,
    })
  }

  if (!safeEqual(parseCookies(req)[cookieName] || '', token)) return send(res, 200, loginPage(title))
  return send(res, 200, docPage(doc))
}

const PUBLIC_FILES = { '/favicon.svg': 'image/svg+xml', '/favicon.ico': 'image/x-icon', '/apple-touch-icon.png': 'image/png' }
// 油猴脚本免登录：同事安装和 Tampermonkey 定时检查更新都拿不到站点登录态
const PUBLIC_SCRIPT = /^\/userscripts\/[A-Za-z0-9_-]+\.user\.js$/

function siteLoginPage(error) {
  return page(
    '登录 · 开发文档',
    `<main class="login">
  <img src="${BASE}/favicon.svg" alt="" width="48" height="48">
  <h1>开发文档</h1>
  <p class="muted">请输入密码登录</p>
  <form method="post">
    <input name="password" type="password" placeholder="密码" autocomplete="current-password" autofocus required>
    <button type="submit">登录</button>
  </form>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
</main>`,
  )
}

// 登录后的响应一律标记为 private，禁止 Cloudflare 等共享缓存缓存。
// 否则 Vite 给 ?v= 模块和构建产物设置的 immutable 长缓存会让 CDN 把需登录的内容（含文档正文、搜索索引）
// 直接返回给未登录的人，也会让新旧模块混用导致页面空白。
function forcePrivateCache(res) {
  const fix = (v) => (/\b(private|no-store)\b/.test(String(v)) ? v : `private, ${v}`)
  const setHeader = res.setHeader.bind(res)
  res.setHeader = (name, value) => setHeader(name, String(name).toLowerCase() === 'cache-control' ? fix(value) : value)
  const writeHead = res.writeHead.bind(res)
  res.writeHead = (status, ...args) => {
    const headers = args.find((a) => a && typeof a === 'object' && !Array.isArray(a))
    for (const k of Object.keys(headers || {})) if (k.toLowerCase() === 'cache-control') headers[k] = fix(headers[k])
    if (!res.getHeader('cache-control') && !Object.keys(headers || {}).some((k) => k.toLowerCase() === 'cache-control')) {
      setHeader('Cache-Control', 'private, no-cache')
    }
    return writeHead(status, ...args)
  }
}

// 只允许站内相对路径，防止登录后被跳到外站
function safeNext(next) {
  return typeof next === 'string' && next.startsWith(`${BASE}/`) && !next.startsWith(`${BASE}/__`) ? next : `${BASE}/`
}

async function handleLogin(req, res, url) {
  if (!hasPassword()) return send(res, 503, page('未设置密码', '<main class="login"><h1>尚未设置登录密码</h1><p class="muted">在文档仓库运行 npm run passwd</p></main>'))
  if (req.method !== 'POST') return send(res, 200, siteLoginPage())
  const key = `${clientIp(req)}|login`
  if (tooManyFails(key)) return send(res, 429, siteLoginPage('尝试次数过多，请 10 分钟后再试'))
  const password = new URLSearchParams(await readBody(req)).get('password') || ''
  if (!checkPassword(password)) {
    fails.get(key).push(Date.now())
    return send(res, 401, siteLoginPage('密码错误'))
  }
  send(res, 303, '', { Location: safeNext(url.searchParams.get('next')), 'Set-Cookie': sessionCookie(isHttps(req)) })
}

async function middleware(req, res, next) {
  try {
    const url = new URL(req.url, 'http://localhost')
    // 前缀外的请求（如旧链接 /s/<id>、根路径）跳到 /dp 下
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 404, { error: 'not found' })
      return send(res, 302, '', { Location: `${BASE}${url.pathname}${url.search}` })
    }
    const pathname = url.pathname.slice(BASE.length) || '/'
    const mode = accessMode(req)
    // 开源库文件，不含文档内容，分享页访客免登录可取
    if (pathname === '/__share/mermaid.min.js' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' })
      return void fs.createReadStream(MERMAID_JS).pipe(res)
    }
    const m = pathname.match(/^\/s\/([A-Za-z0-9_-]{4,32})\/?$/)
    if (m && (req.method === 'GET' || req.method === 'POST')) return await handleShare(req, res, m[1])

    if (mode === 'login') {
      if (pathname === '/__login') return await handleLogin(req, res, url)
      if (pathname === '/__logout') return send(res, 303, '', { Location: `${BASE}/__login`, 'Set-Cookie': clearSessionCookie() })
      if (!PUBLIC_FILES[pathname] && !PUBLIC_SCRIPT.test(pathname) && !isLoggedIn(parseCookies(req)[SESSION_COOKIE])) {
        const wantsPage = req.method === 'GET' && (req.headers.accept || '').includes('text/html')
        if (wantsPage) return send(res, 302, '', { Location: `${BASE}/__login?next=${encodeURIComponent(url.pathname + url.search)}` })
        return json(res, 401, { error: '未登录' })
      }
      forcePrivateCache(res)
    }

    if (pathname.startsWith('/__share/api/')) return await handleApi(req, res, url)
    if (pathname.startsWith('/__edit/api/')) return await handleEditApi(req, res, url)
    if (pathname === '/__logout') return send(res, 303, '', { Location: `${BASE}/` })
    next()
  } catch (e) {
    console.error(e)
    send(res, 500, page('Error', '<main class="login"><h1>服务出错</h1></main>'))
  }
}

export function sharePlugin() {
  return {
    name: 'doc-share',
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  }
}

const CSS = `
*{box-sizing:border-box}
html{scroll-padding-top:64px}
body{margin:0;background:var(--reading-paper);color:var(--reading-ink);font:14px/1.6 var(--reading-font);-webkit-font-smoothing:antialiased}
:focus-visible{outline:2px solid var(--reading-link);outline-offset:2px}
button,input{color:inherit;font:inherit}
button,summary{cursor:pointer}
.icon{width:16px;height:16px;flex:none;vertical-align:middle}
.login{max-width:360px;margin:18vh auto 0;padding:0 16px;text-align:center}
.login h1{font-size:20px;margin:16px 0 4px}
.muted{color:var(--reading-muted);margin:0 0 24px}
.login form{display:flex;gap:8px}
.login input{flex:1;min-width:0;padding:10px 12px;border:1px solid var(--reading-line);border-radius:4px;background:var(--reading-surface)}
.login button{padding:0 16px;border:0;border-radius:4px;background:var(--reading-ink);color:var(--reading-paper);font-weight:600}
.error,.doc .unresolved{color:#eb5757}
.bar{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:12px;height:48px;padding:0 24px;border-bottom:1px solid var(--reading-line);background:var(--reading-paper)}
.brand,.controls,.controls button,.meta time{display:inline-flex;align-items:center;gap:8px}
.tag{padding:4px 8px;border-radius:99px;background:var(--reading-hover);color:var(--reading-muted);font-size:12px;font-weight:500;line-height:1}
.controls button{gap:6px;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:var(--reading-muted);font-size:13px;font-weight:500}
.controls button:hover,.controls button[aria-pressed=true]{background:var(--reading-hover);color:var(--reading-ink)}
.sun-icon,.dark .moon-icon{display:none}
.dark .sun-icon{display:inline}
.layout{display:grid;grid-template-columns:minmax(0,var(--reading-width));justify-content:center;align-items:start;gap:48px;padding:48px 32px 96px}
.layout:has(>.toc){grid-template-columns:minmax(0,var(--reading-width)) 200px}
.doc{min-width:0;width:100%;overflow-wrap:anywhere}
.doc h1,.doc h2,.doc h3,.doc h4{letter-spacing:-.01em}
.doc h1{font-size:32px;line-height:1.2;font-weight:600;margin:4px 0 12px}
.doc h1+p{font-size:16px;line-height:1.6;margin:0}
.meta{margin-top:16px;padding-bottom:16px;border-bottom:1px solid var(--reading-line);color:var(--reading-muted);font-size:12px}
.doc h2{font-size:24px;font-weight:600;line-height:1.3;margin:48px 0 12px}
.doc h3{font-size:20px;font-weight:500;line-height:1.4;margin:32px 0 12px}
.doc h4{font-size:17px;font-weight:550;margin:28px 0 8px}
.doc a{color:var(--reading-link);text-underline-offset:2px}
.doc .header-anchor{display:none}
.doc :not(pre)>code{background:var(--reading-hover);border-radius:4px;padding:2px 5px;font-size:.875em}
.doc div[class*=language-]{position:relative;overflow-x:auto;margin:16px 0;border-radius:4px;background:var(--reading-hover)}
.doc div[class*=language-] .lang,.doc div[class*=language-] .copy{display:none}
.doc pre{margin:0;padding:16px;font-size:14px;line-height:1.6;background:transparent!important}
.doc .shiki span{color:var(--shiki-light)}
.dark .doc .shiki span{color:var(--shiki-dark)}
.doc blockquote{margin:16px 0;padding:0 16px;border-left:3px solid var(--reading-line);color:var(--reading-muted)}
.doc .custom-block{border-radius:4px;padding:12px 16px;margin:16px 0;background:var(--reading-hover)}
.doc .custom-block-title{font-weight:600;margin:0}
.doc img{max-width:100%}
.doc .mermaid-block{margin:16px 0;overflow-x:auto;text-align:center}
.doc .mermaid-block foreignObject :is(p,div,span){margin:0;line-height:1.5}
.toc{position:sticky;top:72px;max-height:calc(100vh - 96px);overflow:auto;scrollbar-width:thin}
.outline-title{margin:0 0 12px;padding-left:8px;font-size:12px;color:var(--reading-muted)}
.toc ul,.toc-m ul{list-style:none;margin:0;padding:0}
.toc ul.root{border-left:1px solid var(--reading-line)}
.toc ul.nested,.toc-m ul.nested{padding-left:12px}
a.outline-link{display:block;border-radius:4px;padding:4px 8px 4px 12px;text-decoration:none;color:var(--reading-muted);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
a.outline-link:hover{color:var(--reading-ink);background:var(--reading-hover)}
.toc li{position:static}
.toc .root>li{position:relative}
.toc a[aria-current]{color:var(--reading-ink);font-weight:500}
.toc a[aria-current]::before{content:"";position:absolute;left:-1px;width:2px;height:1.5em;background:var(--reading-link)}
.toc-m{display:none;margin:16px 0;border:1px solid var(--reading-line);border-radius:4px}
.toc-m summary{padding:8px 12px;font-size:13px;font-weight:500}
.toc-m>ul{padding:8px 12px;border-top:1px solid var(--reading-line)}
@media(max-width:1190px){
  .layout{gap:24px;padding:32px 24px 64px}
}
@media(max-width:960px){
  .layout,.layout:has(>.toc){display:block}
  .doc{max-width:var(--reading-width);margin:auto}
  .toc{display:none}
  .toc-m{display:block}
}
@media(max-width:760px){
  .bar{padding:0 16px}
  .layout{padding:24px 16px 48px}
}
`
