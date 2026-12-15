import { prepareServiceWorker } from './scripts/prepare-service-worker'

export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@comark/nuxt', '@nuxt/ui', '@pinia/nuxt', '@pinia/colada-nuxt'],
  css: ['~/assets/css/main.css'],
  hooks: {
    'nitro:build:public-assets': nitro => prepareServiceWorker(nitro.options.output.publicDir),
  },
  colorMode: {
    preference: 'system',
  },
  app: {
    head: {
      title: 'Pi Simple Web',
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover',
      meta: [
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-title', content: 'Pi' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
        { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#fafafa' },
        { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#09090b' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/pi.svg' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
        // The manifest is served behind the same Cloudflare Access login as the app.
        { rel: 'manifest', href: '/manifest.webmanifest', crossorigin: 'use-credentials' },
      ],
    },
  },
  runtimeConfig: {
    public: {
      apiBase: 'http://127.0.0.1:3001',
    },
  },
})
