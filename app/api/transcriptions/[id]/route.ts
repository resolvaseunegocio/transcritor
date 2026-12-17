import { NextRequest } from 'next/server'
import { deleteUpload } from '@/lib/storage'
import { getJob, getPendingJob, deleteJob, getPending, deletePending, PendingBusyError } from '@/lib/job-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const job = await getJob(id) ?? await getPendingJob(id)
  if (!job) return Response.json({ error: 'Job não encontrado' }, { status: 404 })
  return Response.json(job)
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params

  const pending = await getPending(id)
  if (pending) {
    try {
      await deletePending(id)
    } catch (err) {
      if (err instanceof PendingBusyError) return Response.json({ error: err.message }, { status: 409 })
      throw err
    }
    if (pending.source !== 'live:') await deleteUpload(pending.source).catch(() => {})
    return new Response(null, { status: 204 })
  }

  const job = await getJob(id)
  if (!job) return Response.json({ error: 'Job não encontrado' }, { status: 404 })

  await deleteJob(id)
  return new Response(null, { status: 204 })
}
