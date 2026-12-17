'use client'

import { AiAnalysisPanel } from '@/components/ai-analysis-panel'
import { TranscriptViewer } from '@/components/transcript-viewer'
import type { Job } from '@/types'

type Props = {
  job: Job
  onAnalyzed: (job: Job) => void
  onDelete: () => void
}

/** Tela da call: a transcrição e, embaixo, o resumo com IA. */
export function CallWorkspace({ job, onAnalyzed, onDelete }: Props) {
  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-orange-100 bg-white p-4 sm:p-6">
      <TranscriptViewer job={job} onDelete={onDelete} />

      {job.status === 'completed' ? (
        <section className="flex flex-col gap-4 border-t border-gray-100 pt-5">
          <h3 className="text-sm font-semibold text-gray-900">Resumo com IA</h3>
          <AiAnalysisPanel job={job} onAnalyzed={onAnalyzed} />
        </section>
      ) : (
        <p className="border-t border-gray-100 pt-4 text-xs text-gray-500">
          Transcrição parcial: dá para ler e copiar, mas não para gerar o resumo.
        </p>
      )}
    </div>
  )
}
