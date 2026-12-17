import { NextRequest } from 'next/server'

import { ensureMeetingAnalysis } from '@/lib/meeting-analysis'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const body = await request.json().catch(() => null) as { redo?: unknown } | null
  // Refazer é sempre explícito: descarta só a análise geral salva e gera outra (consome cota).
  const result = await ensureMeetingAnalysis(id, body?.redo === true)
  return result.ok ? Response.json(result.job) : Response.json({ error: result.error }, { status: result.status })
}
