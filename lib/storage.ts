import 'server-only'

import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { CONFIG } from './config'

// Arquivos enviados ficam em data/uploads até a transcrição terminar.
// No banco eles aparecem como "file:<uuid>.<ext>"; o nome original nunca vira caminho.
const PREFIX = 'file:'
const REF_RE = /^file:([0-9a-f-]{36}(?:\.[a-z0-9]{1,8})?)$/

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024 // 2 GB

export class UploadTooLargeError extends Error {
  constructor() { super('Arquivo grande demais (máximo de 2 GB).') }
}

function uploadsDir() {
  return path.join(CONFIG.DATA_DIR, 'uploads')
}

export function isUploadRef(value: unknown): value is string {
  return typeof value === 'string' && REF_RE.test(value)
}

function pathFor(ref: string): string {
  const match = ref.match(REF_RE)
  if (!match) throw new Error('Referência de arquivo inválida')
  return path.join(uploadsDir(), match[1])
}

export async function saveUpload(body: ReadableStream<Uint8Array>, originalName: string): Promise<string> {
  const ext = (originalName.split('.').pop() ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)
  const ref = `${PREFIX}${randomUUID()}${ext ? `.${ext}` : ''}`
  const target = pathFor(ref)
  await mkdir(uploadsDir(), { recursive: true })
  let received = 0
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      callback(received > MAX_UPLOAD_BYTES ? new UploadTooLargeError() : null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(body as WebReadableStream<Uint8Array>), limit, createWriteStream(target))
  } catch (error) {
    await rm(target, { force: true })
    throw error
  }
  return ref
}

export async function readUpload(ref: string): Promise<Buffer> {
  return readFile(pathFor(ref))
}

export async function deleteUpload(ref: string): Promise<void> {
  if (isUploadRef(ref)) await rm(pathFor(ref), { force: true })
}
