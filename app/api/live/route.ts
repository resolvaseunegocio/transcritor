import { NextRequest } from 'next/server'
import { createPending } from '@/lib/job-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Abre uma sessão de gravação ao vivo. O source "live:" marca que não há arquivo para baixar.
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const name: string = body?.name ?? `Call ${new Date().toLocaleString('pt-BR')}`
  const id = await createPending(name, 'live:')
  return Response.json({ id, name })
}
