import { NextRequest } from 'next/server'
import { getPending, savePendingChunk, listPendingChunks, acquirePending, releasePending, PendingBusyError, type PendingLease } from '@/lib/job-store'
import { transcribeAudio, RateLimitError } from '@/lib/groq'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

const MIN_AUDIO_BYTES = 2048

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const pending = await getPending(id)
  if (!pending || pending.source !== 'live:') {
    return Response.json({ error: 'Sessão não encontrada' }, { status: 404 })
  }

  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  const rawIdx = form?.get('idx')
  const idx = typeof rawIdx === 'string' && rawIdx.trim() ? Number(rawIdx) : NaN
  if (!(file instanceof File) || !Number.isInteger(idx) || idx < 0 || idx >= 10000) {
    return Response.json({ error: 'Segmento inválido' }, { status: 400 })
  }

  const diag = form?.get('diag')
  if (typeof diag === 'string') console.log(`[live/diag] idx=${idx} size=${file.size} ${diag.slice(0, 1200)}`)

  if (file.size > 8 * 1024 * 1024) {
    return Response.json({ error: 'Segmento grande demais' }, { status: 413 })
  }

  let lease: PendingLease | undefined
  try {
    lease = await acquirePending(id)
    const existing = (await listPendingChunks(id)).find(c => c.idx === idx)
    if (existing) return Response.json({ idx, text: existing.text })
    // Arquivo só com cabeçalho (sem áudio): conta como trecho vazio, sem gastar cota da Groq.
    if (file.size < MIN_AUDIO_BYTES) {
      await savePendingChunk(lease, idx, '', 0)
      return Response.json({ idx, text: '', empty: true })
    }
    const buffer = Buffer.from(await file.arrayBuffer())
    const result = await transcribeAudio(buffer, file.name || 'segment.webm', 80_000)
    await savePendingChunk(lease, idx, result.text, result.durationSeconds)
    return Response.json({ idx, text: result.text })
  } catch (err) {
    if (err instanceof PendingBusyError) {
      return Response.json({ error: err.message, retryAfterSeconds: 5 }, { status: 429 })
    }
    if (err instanceof RateLimitError) {
      return Response.json(
        { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
        { status: 429 },
      )
    }
    const message = err instanceof Error ? err.message : String(err)
    // A Groq recusou o arquivo: repetir não adianta, então é erro permanente deste trecho.
    if (message.includes('invalid_media_file')) {
      console.error(`[live/segment] idx=${idx} size=${file.size} type=${file.type} mídia inválida`)
      return Response.json({ error: 'Trecho de áudio inválido', permanent: true }, { status: 422 })
    }
    // Só o motivo (nunca o áudio ou o texto da call), para o erro aparecer no terminal.
    console.error(`[live/segment] idx=${idx} size=${file.size} type=${file.type} erro: ${message.slice(0, 500)}`)
    return Response.json({ error: message }, { status: 502 })
  } finally {
    if (lease) await releasePending(lease).catch(() => {})
  }
}
