import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { prepareServiceWorker } from '../apps/web/scripts/prepare-service-worker.ts'

const origin = 'https://pi.example'
const source = new URL('../apps/web/public/sw.js', import.meta.url)

test('the build fingerprints static assets, not the SPA, worker, payloads or update pointer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-assets-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '_nuxt/builds'), { recursive: true })
  for (const path of ['_nuxt/app.js', '_nuxt/app.css', '_nuxt/builds/latest.json', '_nuxt/app.js.map', 'pi.svg', 'index.html', '_payload.js', 'sw.js'])
    await writeFile(join(dir, path), path === 'sw.js' ? '' : path)
  await prepareServiceWorker(dir)
  const manifest = runInNewContext(await readFile(join(dir, 'sw.js'), 'utf8'))
  assert.deepEqual(Object.keys(manifest).sort(), ['/_nuxt/app.css', '/_nuxt/app.js', '/pi.svg'])
  assert.match(manifest['/pi.svg'], /^sha256-/)
  assert.notEqual(manifest['/_nuxt/app.css'], manifest['/_nuxt/app.js'])
})

test('warm assets need no network, failed downloads retry and private requests bypass storage', async () => {
  const handlers: Record<string, (event: unknown) => void> = {}
  const files = new Map<string, Response>([['old', new Response('stale')]])
  const downloads: string[] = []
  const cache = {
    keys: async () => [...files.keys()].map(url => ({ url })),
    delete: async (request: { url: string }) => files.delete(request.url),
    match: async (url: string) => files.get(url)?.clone(),
    put: async (url: string, response: Response) => files.set(url, response),
  }
  runInNewContext(await readFile(source, 'utf8'), {
    URL,
    Response,
    location: { origin },
    __piAssets: { '/app.js': 'js', '/app.css': 'css' },
    caches: { open: async () => cache },
    clients: { claim() {} },
    registration: {},
    skipWaiting() {},
    addEventListener(name: string, handler: (event: unknown) => void) {
      handlers[name] = handler
    },
    async fetch(path: string) {
      downloads.push(path)
      if (path === '/app.css' && downloads.length <= 2)
        throw new Error('Temporary outage')
      return new Response(path)
    },
  })
  const pending: Promise<unknown>[] = []
  const waitUntil = (work: Promise<unknown>) => pending.push(work)
  function request(path: string, mode = 'cors', preloadResponse?: Promise<Response>) {
    let result: Promise<Response> | undefined
    handlers.fetch({
      request: { url: new URL(path, origin).href, method: 'GET', mode, headers: new Headers() },
      waitUntil,
      preloadResponse,
      respondWith(response: Promise<Response>) { result = response },
    })
    return result
  }

  handlers.install({ waitUntil })
  await Promise.all(pending)
  handlers.activate({ waitUntil })
  await Promise.all(pending)
  assert.equal(files.has('old'), false)
  assert.equal(await (await request('/app.js'))?.text(), '/app.js')
  assert.equal(await (await request('/app.css'))?.text(), '/app.css')
  await Promise.all(pending)
  assert.equal(await (await request('/app.css'))?.text(), '/app.css')
  const page = Promise.resolve(new Response('Sign in', { status: 401 }))
  assert.equal((await request('/sessions/id', 'navigate', page))?.status, 401)
  assert.deepEqual(downloads, ['/app.js', '/app.css', '/app.css'])
  for (const path of ['/api/sessions', '/api/conversations/id/events', '/sw.js', '/app.js?other', 'https://elsewhere.example/app.js'])
    assert.equal(request(path), undefined)
})
