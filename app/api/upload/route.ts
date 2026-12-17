import { NextRequest } from 'next/server'
import { MAX_UPLOAD_BYTES, UploadTooLargeError, saveUpload } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Recebe o arquivo cru (corpo da requisição) e grava em data/uploads, sem carregar tudo na memória.
// O nome original vem no cabeçalho x-file-name (codificado) e só serve para a extensão.
export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_UPLOAD_BYTES) return Response.json({ error: new UploadTooLargeError().message }, { status: 413 })
  if (!request.body) return Response.json({ error: 'Arquivo vazio' }, { status: 400 })
  const originalName = decodeURIComponent(request.headers.get('x-file-name') ?? 'arquivo').slice(0, 200)
  try {
    const fileRef = await saveUpload(request.body, originalName)
    return Response.json({ fileRef })
  } catch (error) {
    if (error instanceof UploadTooLargeError) return Response.json({ error: error.message }, { status: 413 })
    console.error('[upload]', error)
    return Response.json({ error: 'Não foi possível salvar o arquivo' }, { status: 500 })
  }
}
