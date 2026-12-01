import DefaultTheme from 'vitepress/theme'
import DocBreadcrumb from './DocBreadcrumb.vue'
import DocMetaBar from './DocMetaBar.vue'
import { h } from 'vue'
import LogoutButton from './LogoutButton.vue'
import Mermaid from './Mermaid.vue'
import ReadingWidth from './ReadingWidth.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('Mermaid', Mermaid)
    app.component('DocMetaBar', DocMetaBar)
  },
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      'doc-before': () => h(DocBreadcrumb),
      'nav-bar-content-after': () => [h(ReadingWidth), h(LogoutButton)],
    }),
}
