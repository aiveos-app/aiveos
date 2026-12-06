import type { FileEntry } from './api.js'

export const FILE_UPLOAD_CHUNK_BYTES = 1024 * 1024
export const FILE_UPLOAD_CONCURRENCY = 2
export const FILE_UPLOAD_BATCH_SIZE = 128
export const FILE_UPLOAD_CHANNEL = 'aiveos-upload-v1'
export const FILE_UPLOAD_FRAGMENT_BYTES = 16 * 1024
export const FILE_UPLOAD_ID = /^[a-f0-9]{32}$/
export const FILE_UPLOAD_PART_NAME = /^\.aiveos-upload-[a-f0-9]{32}\.part$/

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

const HEADER_BYTES = 72
export const FILE_UPLOAD_PACKET_BYTES = HEADER_BYTES + FILE_UPLOAD_CHUNK_BYTES
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function packFileUploadChunk({ requestId, uploadId, offset, bytes }: FileUploadChunk): Uint8Array<ArrayBuffer> {
  const packet = new Uint8Array(HEADER_BYTES + bytes.length)
  packet.set(encoder.encode(requestId), 0)
  packet.set(encoder.encode(uploadId), 32)
  new DataView(packet.buffer).setFloat64(64, offset)
  packet.set(bytes, HEADER_BYTES)
  return packet
}

export function unpackFileUploadChunk(packet: Uint8Array): FileUploadChunk {
  if (packet.length <= HEADER_BYTES || packet.length > FILE_UPLOAD_PACKET_BYTES)
    throw new Error('invalid upload packet')
  const requestId = decoder.decode(packet.subarray(0, 32))
  const uploadId = decoder.decode(packet.subarray(32, 64))
  const offset = new DataView(packet.buffer, packet.byteOffset, HEADER_BYTES).getFloat64(64)
  if (
    !FILE_UPLOAD_ID.test(requestId) ||
    !FILE_UPLOAD_ID.test(uploadId) ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    throw new Error('invalid upload packet')
  }
  return { requestId, uploadId, offset, bytes: packet.subarray(HEADER_BYTES) }
}
