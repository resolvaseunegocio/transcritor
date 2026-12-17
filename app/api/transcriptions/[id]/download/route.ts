import { NextRequest } from 'next/server'
import { getJob, getPendingJob } from '@/lib/job-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const job = await getJob(id) ?? await getPendingJob(id)

  if (!job || !['completed', 'partial'].includes(job.status)) {
    return Response.json({ error: 'Transcrição não encontrada ou incompleta' }, { status: 404 })
  }

  const safeName = job.originalName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-\s]/g, '_')
  const filename = `${safeName}-transcricao.txt`

  return new Response((job.status === 'partial' ? 'TRANSCRIÇÃO PARCIAL — contém trechos ausentes ou encerramento não confirmado.\n\n' : '') + (job.text ?? ''), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}
