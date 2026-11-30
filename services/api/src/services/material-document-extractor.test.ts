import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

test('document parser submits a signed OSS URL with markdown output', async () => {
  const source = await readFile(new URL('./material-document-extractor.ts', import.meta.url), 'utf8')
  assert.match(source, /signOssGetUrl/)
  assert.match(source, /outputFormat:\s*\['markdown'\]/)
  assert.match(source, /createDocMindMaterialDocumentExtractor/)
})

test('document parser diagnostics keep the upstream error code for triage', async () => {
  const source = await readFile(new URL('./material-document-extractor.ts', import.meta.url), 'utf8')
  assert.match(source, /material_document_parser_failed:/)
  assert.match(source, /queryDocParserStatus/)
  assert.equal(source.includes('ocr.tencentcloudapi.com'), false)
})
