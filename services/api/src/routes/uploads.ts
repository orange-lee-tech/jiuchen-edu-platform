import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppEnv } from '../config/env.js'
import type { DatabaseContext } from '../db/client.js'
import { MAX_ASSESSMENT_DOCUMENT_BYTES } from '../services/assessment-import.js'
import {
  buildOssObjectKey,
  createOssPostPolicy,
  ossFileId,
  readOssConfig,
  type OssNamespace,
} from '../services/oss-storage.js'
import { MAX_SCHEDULE_SPREADSHEET_BYTES } from '../services/schedule-parser.js'
import { resolveSessionUser } from '../services/session.js'

const uploadPolicySchema = z
  .object({
    namespace: z.enum(['schedule-imports', 'assessment-imports']),
    fileName: z.string().trim().min(1).max(200),
  })
  .strict()

const NAMESPACE_MAX_BYTES: Record<OssNamespace, number> = {
  'schedule-imports': MAX_SCHEDULE_SPREADSHEET_BYTES,
  'assessment-imports': MAX_ASSESSMENT_DOCUMENT_BYTES,
}

export function registerUploadRoutes(
  app: FastifyInstance,
  database: DatabaseContext,
  env: AppEnv,
) {
  // 小程序无法持有长期凭证，直传 OSS 的表单签名由服务端按用户路径签发。
  app.post('/me/uploads/policy', async (request, reply) => {
    if (!database.configured) {
      return reply.code(503).send({ ok: false, error: 'database_not_configured' })
    }
    const session = await resolveSessionUser(request, database)
    if (!session) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    if (
      !['user', 'student'].includes(session.role) ||
      ('readOnly' in session && session.readOnly)
    ) {
      return reply.code(403).send({ ok: false, error: 'upload_policy_forbidden' })
    }

    const parsed = uploadPolicySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: 'invalid_upload_policy_payload' })
    }

    const config = readOssConfig(env)
    if (!config) {
      return reply
        .code(503)
        .send({ ok: false, error: 'upload_storage_not_configured' })
    }

    const key = buildOssObjectKey(
      parsed.data.namespace,
      session.userId,
      parsed.data.fileName,
      randomUUID().slice(0, 8),
    )
    const upload = createOssPostPolicy(config, {
      key,
      maxBytes: NAMESPACE_MAX_BYTES[parsed.data.namespace],
    })

    return {
      ok: true,
      fileID: ossFileId(config.bucket, key),
      upload,
    }
  })
}
