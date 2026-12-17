'use client'

import { useState } from 'react'

import type { Job } from '@/types'

type Props = {
  job: Job
  onDelete: () => void
}

// Instrução que acompanha a transcrição ao colar no ChatGPT. Ajuste aqui para mudar o pedido padrão.
const GPT_INSTRUCTION =
  'Analise a transcrição desta call: resumo fundamentado, insights, objeções, feedback e próximos passos. Entregue o relatório em PDF.'

const quiet =
  'inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-xs font-medium text-gray-600 transition hover:bg-orange-50 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500'

/** Cabeçalho da call e a transcrição, com copiar e baixar. */
export function TranscriptViewer({ job, onDelete }: Props) {
  const [copied, setCopied] = useState<'' | 'text' | 'gpt'>('')
  const words = job.text?.split(/\s+/).filter(Boolean).length ?? 0

  async function copy(kind: 'text' | 'gpt') {
    if (!job.text) return
    const partial = job.status === 'partial' ? 'TRANSCRIÇÃO PARCIAL — contém trechos ausentes ou encerramento não confirmado.\n\n' : ''
    await navigator.clipboard.writeText(kind === 'gpt' ? `${GPT_INSTRUCTION}\n\nTranscrição:\n${job.text}` : partial + job.text)
    setCopied(kind)
    setTimeout(() => setCopied(''), 2000)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-gray-900">{job.originalName}</h2>
          <p className="text-xs text-gray-500">
            {formatDate(job.createdAt)}
            {words ? ` · ${words.toLocaleString('pt-BR')} palavras` : ''}
          </p>
        </div>
        <button type="button" onClick={onDelete} className={`${quiet} text-red-500 hover:bg-red-50 hover:text-red-600`}>
          Excluir
        </button>
      </div>

      {job.status === 'partial' ? (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <p className="font-semibold">Transcrição parcial</p>
          <p className="mt-1 break-words">{job.error}</p>
        </div>
      ) : null}

      <details open className="group rounded-lg border border-gray-100 bg-gray-50/60">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 px-3 py-1 text-xs font-medium text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500">
          <span className="transition group-open:rotate-90" aria-hidden>▸</span> Ver transcrição
        </summary>
        <div className="border-t border-gray-100">
          <div className="flex flex-wrap gap-1 px-2 pt-2">
            <button type="button" onClick={() => void copy('text')} className={quiet}>{copied === 'text' ? 'Copiado' : 'Copiar'}</button>
            <button type="button" onClick={() => void copy('gpt')} className={quiet}>{copied === 'gpt' ? 'Copiado' : 'Copiar para o GPT'}</button>
            <a href={`/api/transcriptions/${job.id}/download`} className={quiet}>Baixar TXT</a>
          </div>
          <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 pt-2 font-sans text-sm leading-7 text-gray-700">
            {job.text}
          </pre>
        </div>
      </details>
    </div>
  )
}

function formatDate(iso: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}
