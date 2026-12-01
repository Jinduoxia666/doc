import { computed } from 'vue'
import { useData } from 'vitepress'

export function useDocLocation() {
  const { page, theme } = useData()
  const category = computed(() => theme.value.sidebar?.['/' + page.value.relativePath.split('/')[0] + '/']?.[0])
  const entry = computed(() => {
    const path = '/' + page.value.relativePath.replace(/\.md$/, '')
    for (const month of category.value?.items ?? []) {
      const found = month.items?.find((doc: { link: string }) => doc.link === path)
      if (found) return found
    }
  })
  return { category, entry }
}
