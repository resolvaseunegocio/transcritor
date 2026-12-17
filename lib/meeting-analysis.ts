import 'server-only'

import { analyzeTranscription } from './ai-service'
import {
  acquireJobAnalysis,
  clearJobAnalysis,
  completeJobAnalysis,
  getJob,
  releaseJobAnalysis,
} from './job-store'
import type { Job } from '@/types'

export type MeetingAnalysisResult = { ok: true; job: Job } | { ok: false; status: number; error: string }

/**
 * Análise da reunião. Idempotente: com análise salva devolve a mesma, sem chamar a Groq,
 * a menos que `redo` peça explicitamente outra.
 */
export async function ensureMeetingAnalysis(id: string, redo = false): Promise<MeetingAnalysisResult> {
  let existing = await getJob(id)
  if (!existing) return { ok: false, status: 404, error: 'Transcrição não encontrada' }
  if (redo && existing.analysis) {
    if (!(await clearJobAnalysis(id))) {
      return { ok: false, status: 409, error: 'Esta transcrição está sendo analisada. Aguarde alguns instantes.' }
    }
    existing = (await getJob(id)) ?? existing
  }
  if (existing.analysis) return { ok: true, job: existing }
  if (existing.status !== 'completed' || !existing.text) {
    return { ok: false, status: 409, error: 'A transcrição precisa estar concluída antes da análise' }
  }

  const lease = await acquireJobAnalysis(id)
  if (!lease) {
    const current = await getJob(id)
    if (current?.analysis) return { ok: true, job: current }
    return { ok: false, status: 409, error: 'Esta transcrição já está sendo analisada. Aguarde alguns instantes.' }
  }
  try {
    const analysis = await analyzeTranscription(lease.text)
    return { ok: true, job: await completeJobAnalysis(lease, analysis) }
  } catch (error) {
    return { ok: false, status: 502, error: error instanceof Error ? error.message : 'Falha ao analisar a transcrição' }
  } finally {
    await releaseJobAnalysis(lease).catch(() => {})
  }
}
