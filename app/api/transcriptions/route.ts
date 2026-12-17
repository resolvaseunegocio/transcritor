import { NextRequest } from 'next/server'
import {
  getJob,
  acquirePending,
  releasePending,
  PendingBusyError,
  type PendingLease,
  listJobs,
  createPending,
  getPending,
  getPendingJob,
  setPendingNote,
  savePendingChunk,
  listPendingChunks,
} from '@/lib/job-store'
import { transcribeAudio } from '@/lib/groq'
import { compressAudioForGroq } from '@/lib/audio'
import { finalizePending } from '@/lib/finalize'
import { deleteUpload, isUploadRef, readUpload } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET() {
  return Response.json(await listJobs())
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const pendingId: string | undefined = body?.pendingId
  let source: string | undefined = body?.fileRef
  let originalName: string = String(body?.originalName ?? 'arquivo').slice(0, 200)

  if (pendingId !== undefined && (typeof pendingId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pendingId))) {
    return Response.json({ error: 'Identificador inválido' }, { status: 400 })
  }
  if (pendingId) {
    const completed = await getJob(pendingId)
    if (completed) return Response.json(completed)
    const pending = await getPending(pendingId)
    if (!pending) {
      const completed = await getJob(pendingId)
      if (completed) return Response.json(completed)
      return Response.json({ error: 'Transcrição pausada não encontrada' }, { status: 404 })
    }
    source = pending.source
    originalName = pending.originalName
  }

  if (typeof source !== 'string' || !source) {
    return Response.json({ error: 'Campo "fileRef" obrigatório' }, { status: 400 })
  }

  if (!(pendingId && source === 'live:') && !isUploadRef(source)) {
    return Response.json({ error: 'Arquivo inválido' }, { status: 400 })
  }

  const uploadId = pendingId ?? (await createPending(originalName, source))

  let lease: PendingLease | undefined
  try {
    lease = await acquirePending(uploadId)
    if (source === 'live:') return Response.json(await finalizePending(lease))
    const rawBuffer = await readUpload(source)
    const { chunks, filename } = await compressAudioForGroq(rawBuffer, originalName)

    const done = new Map((await listPendingChunks(uploadId)).map(c => [c.idx, c]))

    for (let idx = 0; idx < chunks.length; idx++) {
      if (done.has(idx)) continue
      const result = await transcribeAudio(chunks[idx], filename)
      await savePendingChunk(lease, idx, result.text, result.durationSeconds)
      done.set(idx, { idx, text: result.text, durationSeconds: result.durationSeconds ?? 0 })
    }

    const job = await finalizePending(lease, chunks.length)

    await deleteUpload(source).catch(() => {})

    return Response.json(job)
  } catch (err) {
    if (err instanceof PendingBusyError) {
      const completed = await getJob(uploadId)
      if (completed) return Response.json(completed)
      return Response.json({ error: err.message }, { status: 409 })
    }
    // A confirmação do banco pode se perder depois de a transação ter sido aplicada.
    const completed = await getJob(uploadId)
    if (completed) {
      if (source !== 'live:') await deleteUpload(source).catch(() => {})
      return Response.json(completed)
    }
    // Qualquer falha preserva o áudio e os trechos já confirmados no banco.
    // Se o banco também estiver indisponível, a pendência continua existindo.
    if (lease) {
      const doneCount = (await listPendingChunks(uploadId)).length
      const message = err instanceof Error ? err.message : 'Falha ao processar o áudio'
      await setPendingNote(lease,
        `${message} ${doneCount} parte(s) salva(s). Clique em Retomar para tentar novamente.`,
      )
    }
    const paused = await getPendingJob(uploadId)
    return Response.json(paused, { status: 202 })
  } finally {
    if (lease) await releasePending(lease).catch(() => {
      // Se o banco cair, a trava expira e permite uma nova tentativa.
    })
  }
}
