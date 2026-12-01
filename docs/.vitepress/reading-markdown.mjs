// 阅读页与纯 HTML 分享页使用同一套 Markdown 排版，保留原文和标题锚点。
function markPrefix(Token, children, prefix, className) {
  const open = new Token('span_open', 'span', 1)
  open.attrSet('class', className)
  const text = new Token('text', '', 0)
  text.content = prefix
  children[0].content = children[0].content.slice(prefix.length)
  children.unshift(open, text, new Token('span_close', 'span', -1))
}

export function readingMarkdown(md) {
  md.renderer.rules.table_open = (tokens, index, options, env, renderer) => {
    const headers = []
    for (let i = index + 1; i < tokens.length && tokens[i].type !== 'thead_close'; i++) {
      if (tokens[i].type === 'inline') headers.push(tokens[i].content.trim())
    }
    if (headers.length === 3 && /^(原)?编号$/.test(headers[0]) && headers[2].endsWith('来源')) {
      tokens[index].attrJoin('class', 'reading-rule-table')
    }
    return '<div class="reading-table" tabindex="0" role="region" aria-label="数据表格">' +
      renderer.renderToken(tokens, index, options)
  }
  md.renderer.rules.table_close = () => '</table></div>\n'

  md.core.ruler.push('reading-layout', ({ tokens, Token, env }) => {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type === 'th_open') token.attrSet('scope', 'col')
      if (token.type !== 'paragraph_open' && token.type !== 'heading_open') continue
      const children = tokens[i + 1]?.children
      if (children?.[0]?.type !== 'text') continue
      const text = children[0].content
      if (token.type === 'heading_open') {
        const number = text.match(/^\d+(?:\.\d+)*[ \t]+(?=\S)/)
        if (number) markPrefix(Token, children, number[0], 'reading-section-number')
      } else {
        const label = text.match(/^\d{4}-\d{2}-\d{2}\s+补充确认[：:]/)
        if (label) {
          token.attrJoin('class', 'reading-note')
          markPrefix(Token, children, label[0], 'reading-note-title')
        }
      }
    }

    // realPath 仅由 VitePress 的页面编译传入；搜索索引和分享页独立渲染。
    if (!env.realPath || (env.frontmatter?.layout ?? 'doc') !== 'doc') return
    const heading = tokens.findIndex(t => t.type === 'heading_close' && t.tag === 'h1' && t.level === 0)
    let at = heading + 1
    if (heading >= 0 && tokens[at]?.type === 'paragraph_open') {
      at = tokens.findIndex((t, i) => i > heading && t.type === 'paragraph_close') + 1
    }
    const bar = new Token('html_block', '', 0)
    bar.content = '<DocMetaBar />\n'
    tokens.splice(at, 0, bar)
  })

  const fence = md.renderer.rules.fence
  md.renderer.rules.fence = (tokens, idx, ...args) => {
    const token = tokens[idx]
    if (token.info.trim() === 'mermaid') {
      return `<Mermaid code="${encodeURIComponent(token.content)}" />`
    }
    return fence(tokens, idx, ...args)
  }
}
