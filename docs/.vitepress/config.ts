import { defineConfig } from 'vitepress'

const repository = 'https://github.com/Kevinjohn/oss-adonisjs-upload-guard'

export default defineConfig({
  title: 'Upload Guard for AdonisJS',
  description:
    'Post-auth bounded multipart intake, magic-byte sniffing, guaranteed temp cleanup and single-use private staging for AdonisJS 7',
  base: '/oss-adonisjs-upload-guard/',
  cleanUrls: true,
  transformPageData(pageData) {
    if (pageData.relativePath.startsWith('reference/api/')) {
      pageData.frontmatter.editLink = false
    }
  },
  themeConfig: {
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repository }],
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Staging', link: '/guide/staging' },
      { text: 'API', link: '/reference/api/' },
    ],
    sidebar: [
      {
        text: 'Guide',
        items: [
          { text: 'Getting started', link: '/guide/getting-started' },
          { text: 'Private staging', link: '/guide/staging' },
        ],
      },
      {
        text: 'Reference',
        items: [{ text: 'API reference', link: '/reference/api/' }],
      },
    ],
  },
})
