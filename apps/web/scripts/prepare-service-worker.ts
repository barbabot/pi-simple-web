import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

function isAsset(path: string) {
  // Nuxt polls latest.json to discover new deployments. Never pin that pointer,
  // prerendered pages, payloads, source maps or the service worker itself.
  if (path === 'sw.js' || path.startsWith('api/') || /(?:^|\/)_payload\./.test(path))
    return false
  return /\.(?:m?js|css|wasm|webmanifest|woff2?|ttf|otf|eot|svg|ico|png|jpe?g|gif|webp|avif)$/i.test(path)
    || /^_nuxt\/builds\/meta\/[^/]+\.json$/.test(path)
}

// Run after Nitro copies the client bundles, before packaging the public files.
// Embedding the revisions makes the browser update sw.js when any asset changes.
export async function prepareServiceWorker(publicDir: string) {
  const assets: Record<string, string> = {}
  const entries = await readdir(publicDir, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  for (const absolute of files.sort()) {
    const file = relative(publicDir, absolute)
    const parts = file.split(sep)
    if (!isAsset(parts.join('/')))
      continue
    const bytes = await readFile(absolute)
    assets[`/${parts.map(encodeURIComponent).join('/')}`] = `sha256-${createHash('sha256').update(bytes).digest('base64')}`
  }

  const worker = join(publicDir, 'sw.js')
  const source = await readFile(worker, 'utf8')
  await writeFile(worker, `globalThis.__piAssets = ${JSON.stringify(assets)};\n${source}`)
}
