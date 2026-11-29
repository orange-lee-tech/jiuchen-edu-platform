import { createHmac } from 'node:crypto'
import type { AppEnv } from '../config/env.js'

/**
 * 阿里云 OSS 存储适配层。
 *
 * 约定 fileID 形式为 `oss://<bucket>/<key>`，与旧的 `cloud://` 语义对齐，
 * 上层只需要透传字符串即可。上传走小程序直传（PostObject 表单 + 服务端签发的
 * policy），服务端只做下载与删除，因此这里手写 V1 签名，不引入额外 SDK。
 */

export type OssNamespace = 'schedule-imports' | 'assessment-imports'

export type OssConfig = {
  bucket: string
  region: string
  accessKeyId: string
  accessKeySecret: string
  /** 对外可访问的基地址，例如 https://files.jiuchenedu.com；为空时按 endpoint 推导 */
  publicBaseUrl: string | null
}

const FILE_ID_PREFIX = 'oss://'

export function readOssConfig(env: AppEnv): OssConfig | null {
  if (
    !env.OSS_BUCKET ||
    !env.OSS_REGION ||
    !env.OSS_ACCESS_KEY_ID ||
    !env.OSS_ACCESS_KEY_SECRET
  ) {
    return null
  }

  return {
    bucket: env.OSS_BUCKET,
    region: env.OSS_REGION,
    accessKeyId: env.OSS_ACCESS_KEY_ID,
    accessKeySecret: env.OSS_ACCESS_KEY_SECRET,
    publicBaseUrl: env.OSS_PUBLIC_BASE_URL ?? null,
  }
}

export function isOssConfigured(env: AppEnv) {
  return readOssConfig(env) !== null
}

function externalEndpoint(config: OssConfig) {
  return `oss-${config.region}.aliyuncs.com`
}

function internalEndpoint(config: OssConfig) {
  return `oss-${config.region}-internal.aliyuncs.com`
}

function ossHost(config: OssConfig, internal: boolean) {
  const endpoint = internal ? internalEndpoint(config) : externalEndpoint(config)
  return `${config.bucket}.${endpoint}`
}

function encodeObjectKey(key: string) {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function hmacSha1Base64(secret: string, payload: string) {
  return createHmac('sha1', secret).update(payload).digest('base64')
}

export function safePathSegment(value: string) {
  return value.replace(/[^0-9A-Za-z._-]/g, '_')
}

export function buildOssObjectKey(
  namespace: OssNamespace,
  userId: string,
  fileName: string,
  uniqueSuffix: string,
) {
  return [
    namespace,
    safePathSegment(userId),
    `${Date.now()}-${uniqueSuffix}-${safePathSegment(fileName)}`,
  ].join('/')
}

export function ossFileId(bucket: string, key: string) {
  return `${FILE_ID_PREFIX}${bucket}/${key}`
}

export function parseOssFileId(fileID: string) {
  if (!fileID.startsWith(FILE_ID_PREFIX)) return null
  const rest = fileID.slice(FILE_ID_PREFIX.length)
  const separator = rest.indexOf('/')
  if (separator <= 0) return null
  const bucket = rest.slice(0, separator)
  const key = rest.slice(separator + 1)
  if (!bucket || !key) return null
  return { bucket, key }
}

export type OssPostPolicy = {
  /** 直传目标源站，例如 https://files.jiuchenedu.com */
  host: string
  key: string
  policy: string
  signature: string
  accessKeyId: string
  successActionStatus: '200'
  expiration: string
}

/**
 * 生成 PostObject 直传所需表单字段。
 * 微信小程序端使用 wx.uploadFile，只有 multipart/form-data，故只能走 PostObject。
 */
export function createOssPostPolicy(
  config: OssConfig,
  input: { key: string; maxBytes: number; expiresSeconds?: number },
): OssPostPolicy {
  const expiresSeconds = input.expiresSeconds ?? 600
  const expiration = new Date(Date.now() + expiresSeconds * 1000).toISOString()
  const conditions: Array<Record<string, string> | Array<string | number>> = [
    { bucket: config.bucket },
    ['eq', '$key', input.key],
    ['content-length-range', 1, input.maxBytes],
    ['eq', '$success_action_status', '200'],
  ]
  const policy = Buffer.from(
    JSON.stringify({ expiration, conditions }),
    'utf8',
  ).toString('base64')

  return {
    host: config.publicBaseUrl ?? `https://${ossHost(config, false)}`,
    key: input.key,
    policy,
    signature: hmacSha1Base64(config.accessKeySecret, policy),
    accessKeyId: config.accessKeyId,
    successActionStatus: '200',
    expiration,
  }
}

/**
 * 生成带签名的读取 URL（V1 签名）。腾讯云 OCR 等外部服务需要公网可访问链接，
 * 私有 bucket 只能通过签名 URL 提供。
 */
function signedGetUrl(
  config: OssConfig,
  key: string,
  expiresSeconds: number,
  base: string,
) {
  const expires = Math.floor(Date.now() / 1000) + expiresSeconds
  const resource = `/${config.bucket}/${key}`
  const signature = hmacSha1Base64(
    config.accessKeySecret,
    `GET\n\n\n${expires}\n${resource}`,
  )
  const query = [
    `OSSAccessKeyId=${encodeURIComponent(config.accessKeyId)}`,
    `Expires=${expires}`,
    `Signature=${encodeURIComponent(signature)}`,
  ].join('&')
  return `${base.replace(/\/$/, '')}/${encodeObjectKey(key)}?${query}`
}

export function signOssGetUrl(
  config: OssConfig,
  key: string,
  expiresSeconds: number,
) {
  const base = config.publicBaseUrl ?? `https://${ossHost(config, false)}`
  return signedGetUrl(config, key, expiresSeconds, base)
}

async function fetchSignedUrl(url: string, maxBytes?: number) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`oss_object_download_failed_${response.status}`)
  }
  if (maxBytes !== undefined) {
    const declared = Number(response.headers.get('content-length') ?? '0')
    if (declared > maxBytes) {
      await response.body?.cancel()
      throw new Error('oss_object_too_large')
    }
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
    throw new Error('oss_object_too_large')
  }
  return bytes
}

/**
 * 下载对象。ECS 内网访问 OSS 不产生公网流量费，优先内网域名；
 * 本地开发环境解析不到内网域名时自动回退到公网域名。
 */
export async function downloadOssObject(
  config: OssConfig,
  key: string,
  maxBytes?: number,
) {
  const internalUrl = signedGetUrl(
    config,
    key,
    300,
    `https://${ossHost(config, true)}`,
  )
  try {
    return await fetchSignedUrl(internalUrl, maxBytes)
  } catch (error) {
    if (error instanceof Error && error.message === 'oss_object_too_large') {
      throw error
    }
    // 内网域名不可用（例如本地开发）时回退到对外域名。
  }

  return fetchSignedUrl(signOssGetUrl(config, key, 300), maxBytes)
}

export async function deleteOssObject(config: OssConfig, key: string) {
  const date = new Date().toUTCString()
  const resource = `/${config.bucket}/${key}`
  const signature = hmacSha1Base64(
    config.accessKeySecret,
    `DELETE\n\n\n${date}\n${resource}`,
  )
  const response = await fetch(
    `https://${ossHost(config, false)}/${encodeObjectKey(key)}`,
    {
      method: 'DELETE',
      headers: {
        Date: date,
        Authorization: `OSS ${config.accessKeyId}:${signature}`,
      },
    },
  )
  if (!response.ok && response.status !== 404) {
    throw new Error(`oss_object_delete_failed_${response.status}`)
  }
}
