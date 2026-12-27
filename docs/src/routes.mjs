import { defineRouteMiddleware } from '@astrojs/starlight/route-data'
import { BASE, publicUrl } from './site.mjs'

export const onRequest = defineRouteMiddleware(({ locals }) => {
  const route = locals.starlightRoute
  const url = publicUrl(route.entry)
  for (const { attrs } of route.head) {
    if (attrs?.rel === 'canonical') attrs.href = url
    if (attrs?.property === 'og:url') attrs.content = url
    if (attrs?.rel === 'sitemap') attrs.href = BASE + 'sitemap.xml'
  }
})
