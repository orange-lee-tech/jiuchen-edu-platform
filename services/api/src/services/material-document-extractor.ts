import { createRequire } from 'node:module'
import type { AppEnv } from '../config/env.js'
import {
  deleteOssObject,
  parseOssFileId,
  readOssConfig,
  signOssGetUrl,
} from './oss-storage.js'

const require = createRequire(import.meta.url)

const DEFAULT_ENDPOINT = 'docmind-api.cn-hangzhou.aliyuncs.com'
const DEFAULT_TIMEOUT_MS = 180_000
const POLL_INTERVAL_MS = 5_000
const SOURCE_URL_TTL_SECONDS = 600

export type MaterialDocumentKind = 'document' | 'image'

export type MaterialExtractRequest = {
  fileID: string
  fileName: string
  kind: MaterialDocumentKind
  maxPages?: number
  maxBytes?: number
}

export type MaterialExtractResult = {
  text: string
  parser: 'aliyun-docmind-doc-parser'
  warnings: string[]
}

export interface MaterialDocumentExtractor {
  readonly configured: boolean
  extract(input: MaterialExtractRequest): Promise<MaterialExtractResult>
  cleanup(fileID: string): Promise<void>
}

type DocMindStatusBody = {
  code?: string
  message?: string
  data?: {
    status?: string
    processing?: number
    outputFormatResult?: Array<{
      outputType?: string
      outputFileUrl?: string
      pages?: Array<{ outputFileUrl?: string }>
    }>
  }
}

type DocMindSubmitBody = {
  code?: string
  message?: string
  data?: { id?: string }
}

type DocMindClient = {
  submitDocParserJob(request: unknown): Promise<{ body?: DocMindSubmitBody }>
  queryDocParserStatus(request: unknown): Promise<{ body?: DocMindStatusBody }>
}

type DocMindModule = {
  default: new (config: {
    endpoint: string
    accessKeyId: string
    accessKeySecret: string
    type: 'access_key'
    regionId: string
  }) => DocMindClient
  SubmitDocParserJobRequest: new (body: Record<string, unknown>) => unknown
  QueryDocParserStatusRequest: new (body: Record<string, unknown>) => unknown
}

function loadSdk(): DocMindModule {
  // 官方 SDK 为 CommonJS 包，通过 createRequire 加载以获得完整命名导出。
  return require('@alicloud/docmind-api20220711') as DocMindModule
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

async function fetchMarkdown(url: string) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`material_document_parser_failed_result_${response.status}`)
  }
  return response.text()
}

async function pollForMarkdown(
  client: DocMindClient,
  module: DocMindModule,
  id: string,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS)
    const response = await client.queryDocParserStatus(
      new module.QueryDocParserStatusRequest({ id }),
    )
    const body = response.body
    const data = body?.data
    if (body?.code && body.code !== '200') {
      throw new Error(
        `material_document_parser_failed:${body.code}:${body.message ?? ''}`,
      )
    }
    if (!data) continue
    if (data.status === 'failed') {
      throw new Error('material_document_parser_failed:job_failed')
    }
    if (data.status !== 'success') continue

    const markdown = data.outputFormatResult?.find(
      (item) => item.outputType === 'markdown',
    )
    if (markdown?.outputFileUrl) return fetchMarkdown(markdown.outputFileUrl)
    const pageUrl = markdown?.pages?.find((page) => page.outputFileUrl)
      ?.outputFileUrl
    if (pageUrl) return fetchMarkdown(pageUrl)
    throw new Error('material_document_parser_failed:markdown_missing')
  }
  throw new Error('material_document_parser_failed:timeout')
}

export function createDocMindMaterialDocumentExtractor(
  env: AppEnv,
): MaterialDocumentExtractor {
  const ossConfig = readOssConfig(env)
  const configured = Boolean(ossConfig)

  return {
    configured,

    async extract(input) {
      if (!ossConfig) {
        throw new Error('material_document_parser_not_configured')
      }
      const parsed = parseOssFileId(input.fileID)
      if (!parsed || parsed.bucket !== ossConfig.bucket) {
        throw new Error('material_document_temp_url_failed')
      }

      const module = loadSdk()
      const client = new module.default({
        endpoint: env.DOCMIND_ENDPOINT ?? DEFAULT_ENDPOINT,
        accessKeyId: ossConfig.accessKeyId,
        accessKeySecret: ossConfig.accessKeySecret,
        type: 'access_key',
        regionId: ossConfig.region,
      })

      const fileUrl = signOssGetUrl(
        ossConfig,
        parsed.key,
        SOURCE_URL_TTL_SECONDS,
      )
      const submitted = await client.submitDocParserJob(
        new module.SubmitDocParserJobRequest({
          fileUrl,
          fileName: input.fileName,
          outputFormat: ['markdown'],
          ...(input.maxPages ? { pageIndex: `1-${input.maxPages}` } : {}),
        }),
      )
      const body = submitted.body
      const id = body?.data?.id
      if (!id) {
        throw new Error(
          `material_document_parser_failed:${body?.code ?? 'unknown'}:${body?.message ?? ''}`,
        )
      }

      const text = await pollForMarkdown(
        client,
        module,
        id,
        env.DOCMIND_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS,
      )
      if (!text.trim()) {
        throw new Error('material_document_parser_failed:empty_result')
      }

      const warnings =
        input.kind === 'document'
          ? [
              '当前由阿里云文档解析（大模型版）按完整文档识别；建议上传精简材料，并在预填后人工确认关键字段。',
            ]
          : ['图片文字由阿里云文档解析（大模型版）识别；请在预填后人工确认关键字段。']

      return {
        text,
        parser: 'aliyun-docmind-doc-parser',
        warnings,
      }
    },

    async cleanup(fileID) {
      if (!ossConfig) return
      const parsed = parseOssFileId(fileID)
      if (!parsed || parsed.bucket !== ossConfig.bucket) return
      try {
        await deleteOssObject(ossConfig, parsed.key)
      } catch {
        throw new Error('material_document_source_cleanup_failed')
      }
    },
  }
}

export function createUnconfiguredMaterialDocumentExtractor(): MaterialDocumentExtractor {
  return {
    configured: false,
    async extract() {
      throw new Error('material_document_parser_not_configured')
    },
    async cleanup() {},
  }
}
