import { getSavedAuthResult } from './auth'
import { request } from './request'

type UploadPolicyResponse = {
  ok: true
  fileID: string
  upload: {
    host: string
    key: string
    policy: string
    signature: string
    accessKeyId: string
    successActionStatus: string
  }
}

function uploadToOss(
  upload: UploadPolicyResponse['upload'],
  filePath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: upload.host,
      filePath,
      name: 'file',
      timeout: 120000,
      formData: {
        key: upload.key,
        policy: upload.policy,
        OSSAccessKeyId: upload.accessKeyId,
        signature: upload.signature,
        success_action_status: upload.successActionStatus,
      },
      success(result) {
        if (result.statusCode >= 200 && result.statusCode < 300) {
          resolve()
          return
        }
        const detail = String(result.data ?? '').replace(/\s+/g, ' ').slice(0, 120)
        reject(new Error(`文件上传失败(${result.statusCode})${detail ? '：' + detail : ''}`))
      },
      fail(error) {
        reject(new Error(error.errMsg || '文件上传失败'))
      },
    })
  })
}

/**
 * 先向 API 申请一次性直传签名，再把文件直接传到阿里云 OSS。
 * 小程序不持有任何长期云存储凭证。
 */
export async function uploadAuthenticatedFile(input: {
  namespace: 'schedule-imports' | 'assessment-imports'
  filePath: string
  fileName: string
}): Promise<string> {
  const auth = getSavedAuthResult()
  if (!auth) throw new Error('请先登录')

  const policy = await request<UploadPolicyResponse>(
    '/me/uploads/policy',
    'POST',
    {
      namespace: input.namespace,
      fileName: input.fileName,
    },
  )
  await uploadToOss(policy.upload, input.filePath)
  return policy.fileID
}
