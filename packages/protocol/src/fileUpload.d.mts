import type { FileEntry } from './api.js'

export const FILE_UPLOAD_CHUNK_BYTES: number
export const FILE_UPLOAD_CONCURRENCY: 2
export const FILE_UPLOAD_BATCH_SIZE: 128
export const FILE_UPLOAD_CHANNEL: 'aiveos-upload-v1'
export const FILE_UPLOAD_FRAGMENT_BYTES: number
export const FILE_UPLOAD_ID: RegExp
export const FILE_UPLOAD_PART_NAME: RegExp
export const FILE_UPLOAD_PACKET_BYTES: number

export type FileUploadPolicy = 'ask' | 'skip' | 'keepBoth' | 'replace'

export interface FileUploadSource {
  relativePath: string
  type: FileEntry['type']
  size: number
}

export interface FileUploadRequest extends FileUploadSource {
  id: string
  directory: string
  policy: FileUploadPolicy
}

export interface FileUploadStatus {
  state: 'pending' | 'complete' | 'skipped' | 'cancelled'
  offset: number
  entry?: FileEntry
}

export interface FileUploadConflict {
  relativePath: string
  reason: 'exists' | 'type' | 'parent' | 'invalid'
  canReplace: boolean
}

export interface FileUploadCapabilities {
  chunkBytes: number
  webRtc: boolean
}

export interface FileUploadChunk {
  requestId: string
  uploadId: string
  offset: number
  bytes: Uint8Array
}

export interface FileUploadReceipt {
  requestId: string
  status: number
  body: FileUploadStatus | { error: string }
}

export function packFileUploadChunk(chunk: FileUploadChunk): Uint8Array<ArrayBuffer>
export function unpackFileUploadChunk(packet: Uint8Array): FileUploadChunk
