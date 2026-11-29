import type { AppEnv } from '../config/env.js'
import {
  maxScheduleUploadBytes,
  type ParsedSchedule,
} from './schedule-parser.js'
import {
  deleteOssObject,
  downloadOssObject,
  parseOssFileId,
  readOssConfig,
} from './oss-storage.js'

export interface ScheduleStorageProvider {
  download(
    fileID: string,
    sourceType: ParsedSchedule['sourceType'],
  ): Promise<Buffer>
  delete(fileID: string): Promise<void>
}

function parseOwnedFileId(env: AppEnv, fileID: string) {
  const config = readOssConfig(env)
  if (!config) throw new Error('schedule_storage_not_configured')
  const parsed = parseOssFileId(fileID)
  if (!parsed || parsed.bucket !== config.bucket) {
    throw new Error('schedule_file_download_failed')
  }
  return { config, key: parsed.key }
}

export class OssScheduleStorageProvider implements ScheduleStorageProvider {
  constructor(private readonly env: AppEnv) {}

  async download(
    fileID: string,
    sourceType: ParsedSchedule['sourceType'],
  ) {
    const { config, key } = parseOwnedFileId(this.env, fileID)
    const limit = maxScheduleUploadBytes(sourceType)
    const tooLargeError =
      sourceType === 'image'
        ? 'schedule_image_too_large'
        : 'schedule_spreadsheet_too_large'

    let buffer: Buffer
    try {
      buffer = await downloadOssObject(config, key, limit)
    } catch (error) {
      if (error instanceof Error && error.message === 'oss_object_too_large') {
        throw new Error(tooLargeError)
      }
      throw new Error('schedule_file_download_failed')
    }

    if (buffer.byteLength > limit) throw new Error(tooLargeError)
    return buffer
  }

  async delete(fileID: string) {
    const { config, key } = parseOwnedFileId(this.env, fileID)
    try {
      await deleteOssObject(config, key)
    } catch {
      throw new Error('schedule_file_cleanup_failed')
    }
  }
}

export function createScheduleStorageProvider(env: AppEnv) {
  return new OssScheduleStorageProvider(env)
}
