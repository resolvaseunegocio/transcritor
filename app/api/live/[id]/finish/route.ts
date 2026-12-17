import { NextRequest } from 'next/server'
import { getPending, getJob, acquirePending, releasePending, PendingBusyError, type PendingLease } from '@/lib/job-store'
import { finalizePending } from '@/lib/finalize'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const completed = await getJob(id)
  if (completed) return Response.json(completed)
  const pending = await getPending(id)
  if (!pending) {
    const completed = await getJob(id)
    if (completed) return Response.json(completed)
    return Response.json({ error: 'Sessão não encontrada' }, { status: 404 })
  }
  if (pending.source !== 'live:') return Response.json({ error: 'Sessão não encontrada' }, { status: 404 })

  let lease: PendingLease | undefined
  try {
    lease = await acquirePending(id)
    const body = await request.json().catch(() => null)
    const expected = body?.expectedChunks
    if (expected !== undefined && (!Number.isInteger(expected) || expected < 0 || expected > 10000)) {
      return Response.json({ error: 'Quantidade de trechos inválida' }, { status: 400 })
    }
    return Response.json(await finalizePending(lease, expected))
  } catch (err) {
    const completed = await getJob(id)
    if (completed) return Response.json(completed)
    if (err instanceof PendingBusyError) {
      return Response.json({ error: err.message }, { status: 409 })
    }
    return Response.json({ error: 'Não foi possível finalizar. Os trechos salvos foram preservados; tente novamente.' }, { status: 503 })
  } finally {
    if (lease) await releasePending(lease).catch(() => {})
  }
}
