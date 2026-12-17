'use client'

import { useState } from 'react'

import type { Analysis, Job } from '@/types'

type Props = {
  job: Job
  onAnalyzed: (job: Job) => void
}

const TYPE_LABELS: Record<NonNullable<Analysis['meeting_type']>, string> = {
  onboarding: 'Onboarding',
  followup: 'Acompanhamento',
  strategy: 'Estratégia',
  commercial: 'Comercial',
  training: 'Treinamento',
  review: 'Revisão',
  other: 'Outro',
}

const primary =
  'inline-flex min-h-11 items-center justify-center rounded-lg px-5 py-2 text-sm font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60'
const secondary =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-orange-200 bg-white px-4 py-2 text-xs font-medium text-gray-700 transition hover:bg-orange-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60'

/** Gera (sob demanda) o resumo, as decisões e os próximos passos da reunião. */
export function AiAnalysisPanel({ job, onAnalyzed }: Props) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const analysis = job.analysis

  async function analyze(redo = false) {
    setPending(true)
    setError('')
    try {
      const response = await fetch(`/api/transcriptions/${job.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redo }),
      })
      const result = (await response.json().catch(() => ({}))) as Job & { error?: string }
      if (!response.ok) throw new Error(result.error ?? 'Falha ao analisar a transcrição')
      onAnalyzed(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao analisar a transcrição')
    } finally {
      setPending(false)
    }
  }

  async function copyAnalysis() {
    if (!analysis) return
    await navigator.clipboard.writeText(analysisAsText(job.originalName, analysis))
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (!analysis) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <button type="button" onClick={() => void analyze()} disabled={pending} className={primary} style={{ backgroundColor: '#ff3211' }}>
            {pending ? 'Analisando…' : 'Analisar a reunião'}
          </button>
          <p className="text-xs text-gray-500">
            {pending ? 'Reuniões longas levam alguns minutos. Pode deixar esta tela aberta.' : 'Resumo, decisões, tarefas e próximos passos.'}
          </p>
        </div>
        {error ? <p role="alert" className="break-words text-xs font-medium text-red-600">{error}</p> : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Section title="Tipo sugerido" content={analysis.meeting_type ? TYPE_LABELS[analysis.meeting_type] : ''} />
        <Section title="Objetivo" content={analysis.objective ?? ''} />
      </div>
      <ListSection title="Participantes" items={analysis.participants ?? []} />
      <Section title="Resumo" content={analysis.summary} />
      <ListSection title="Tarefas" items={analysis.action_items} />
      <ListSection title="Decisões" items={analysis.decisions} />
      <ListSection title="Próximos passos" items={analysis.next_steps} />
      <ListSection title="Problemas" items={analysis.problems ?? []} />
      <ListSection title="Insights" items={analysis.insights ?? []} />
      <Section title="Notas internas" content={analysis.internal_notes ?? ''} />

      <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-3">
        <button type="button" onClick={() => void copyAnalysis()} className={secondary}>
          {copied ? 'Copiado' : 'Copiar resumo'}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (window.confirm('Refazer a análise substitui a atual e consome cota da Groq. Continuar?')) void analyze(true)
          }}
          className={secondary}
        >
          {pending ? 'Refazendo…' : 'Refazer análise'}
        </button>
      </div>
      {error ? <p role="alert" className="break-words text-xs font-medium text-red-600">{error}</p> : null}
    </div>
  )
}

function analysisAsText(title: string, analysis: Analysis): string {
  const list = (label: string, items: string[] | undefined) =>
    items?.length ? `\n${label}\n${items.map(item => `- ${item}`).join('\n')}\n` : ''
  return [
    `# ${title}\n`,
    analysis.objective ? `Objetivo: ${analysis.objective}\n` : '',
    `\nResumo\n${analysis.summary}\n`,
    list('Tarefas', analysis.action_items),
    list('Decisões', analysis.decisions),
    list('Próximos passos', analysis.next_steps),
    list('Problemas', analysis.problems),
    list('Insights', analysis.insights),
  ].join('')
}

function Section({ title, content }: { title: string; content: string }) {
  if (!content.trim() || /^nenhum[a]?\.?$/i.test(content.trim())) return null
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-gray-500">{title}</p>
      <p className="text-sm leading-6 text-gray-700">{content}</p>
    </div>
  )
}

function ListSection({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-gray-500">{title}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-gray-700 marker:text-orange-300">
        {items.map((item, i) => <li key={i}>{item}</li>)}
      </ul>
    </div>
  )
}
