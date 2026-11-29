import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import {
  buildOssObjectKey,
  createOssPostPolicy,
  ossFileId,
  parseOssFileId,
  signOssGetUrl,
  type OssConfig,
} from './oss-storage.js'

const config: OssConfig = {
  bucket: 'jiuchen-edu-prod-files',
  region: 'cn-hangzhou',
  accessKeyId: 'test-ak',
  accessKeySecret: 'test-sk',
  publicBaseUrl: null,
}

test('oss fileID round-trips and rejects foreign schemes', () => {
  const key = 'schedule-imports/user-1/123-课表.xlsx'
  const fileID = ossFileId(config.bucket, key)
  assert.equal(fileID, 'oss://jiuchen-edu-prod-files/' + key)
  assert.deepEqual(parseOssFileId(fileID), { bucket: config.bucket, key })
  assert.equal(parseOssFileId('cloud://env.bucket/schedule-imports/user-1/a.xlsx'), null)
  assert.equal(parseOssFileId('oss://bucket-only'), null)
  assert.equal(parseOssFileId('oss://bucket/'), null)
})

test('oss object key keeps the user namespace and sanitizes the file name', () => {
  const key = buildOssObjectKey(
    'assessment-imports',
    'user/1',
    '../简历 (1).pdf',
    'abcd1234',
  )
  const segments = key.split('/')
  assert.deepEqual(segments.slice(0, 2), ['assessment-imports', 'user_1'])
  assert.equal(segments.length, 3)
  assert.match(segments[2], /^\d+-abcd1234-.*\.pdf$/)
  assert.equal(key.includes(' '), false)
  assert.equal(key.includes('../'), false)
})

test('post policy is signed with HMAC-SHA1 over the base64 policy', () => {
  const key = 'schedule-imports/user-1/123-a.xlsx'
  const policy = createOssPostPolicy(config, { key, maxBytes: 1024 })

  assert.equal(policy.host, 'https://jiuchen-edu-prod-files.oss-cn-hangzhou.aliyuncs.com')
  assert.equal(policy.accessKeyId, config.accessKeyId)
  assert.equal(policy.successActionStatus, '200')

  const expected = createHmac('sha1', config.accessKeySecret)
    .update(policy.policy)
    .digest('base64')
  assert.equal(policy.signature, expected)

  const decoded = JSON.parse(
    Buffer.from(policy.policy, 'base64').toString('utf8'),
  ) as {
    expiration: string
    conditions: Array<Record<string, string> | string[]>
  }
  assert.equal(Number.isNaN(Date.parse(decoded.expiration)), false)
  assert.deepEqual(decoded.conditions[0], { bucket: config.bucket })
  assert.deepEqual(decoded.conditions[1], ['eq', '$key', key])
  assert.deepEqual(decoded.conditions[2], ['content-length-range', 1, 1024])
})

test('signed GET URL carries credentials and encodes the object key', () => {
  const url = signOssGetUrl(
    { ...config, publicBaseUrl: 'https://files.jiuchenedu.com' },
    'assessment-imports/user-1/123-简历.pdf',
    600,
  )
  assert.ok(url.startsWith('https://files.jiuchenedu.com/assessment-imports/user-1/123-'))
  const query = new URL(url).searchParams
  assert.equal(query.get('OSSAccessKeyId'), 'test-ak')
  assert.ok(Number(query.get('Expires')) > Math.floor(Date.now() / 1000))
  assert.ok((query.get('Signature') ?? '').length > 0)
})
