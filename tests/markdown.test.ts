import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkdown } from '@comark/nuxt/parse'
import { conversationMarkdownOptions } from '@pi-simple-web/shared/conversations/utils/markdown'
import { createStreamingConversationMarkdownParser, parseConversationMarkdown } from '../apps/web/modules/conversations/runtime/app/utils/markdown.ts'

test('conversation Markdown renders headings, formatting, lists, and fenced code', async () => {
  const document = await parseMarkdown('# Heading\n\n**bold** and `code`\n\n- item\n\n```js\nconst x = 1\n```', conversationMarkdownOptions)
  assert.deepEqual(document.nodes, [
    ['h1', {}, 'Heading'],
    ['p', {}, ['strong', {}, 'bold'], ' and ', ['code', {}, 'code']],
    ['ul', {}, ['li', {}, 'item']],
    ['pre', { language: 'js' }, ['code', { class: 'language-js' }, 'const x = 1']],
  ])
})

test('conversation HTML, components, attributes, and unsafe links remain literal', async () => {
  const paragraphs = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '::theme-toggle\n::',
    ':theme-toggle',
    'hello{onclick=alert(1)}',
    '[bad](javascript:alert%281%29)',
  ]
  const document = await parseMarkdown(paragraphs.join('\n\n'), conversationMarkdownOptions)
  assert.deepEqual(document.nodes, paragraphs.map(text => ['p', {}, text]))
})

test('shared conversation Markdown parser caches identical content and streams incrementally', async () => {
  const sample = '**cached** `value` and <script>alert(1)</script>'
  const first = await parseConversationMarkdown(sample)
  const second = await parseConversationMarkdown(`  ${sample}  `)
  assert.strictEqual(first, second)
  assert.deepEqual(first.nodes, [
    ['p', {}, ['strong', {}, 'cached'], ' ', ['code', {}, 'value'], ' and <script>alert(1)</script>'],
  ])

  const streamParse = createStreamingConversationMarkdownParser()
  const step1 = await streamParse('# Title\n\nFirst para')
  const step2 = await streamParse('# Title\n\nFirst para\n\nSecond **para**')
  assert.equal(step1.nodes.length, 2)
  assert.equal(step2.nodes.length, 3)
})
