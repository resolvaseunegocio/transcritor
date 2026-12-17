'use client'

import { useState, useEffect, useCallback } from 'react'
import { UploadZone } from '@/components/upload-zone'
import { LiveRecovery } from '@/components/live-recovery'
import { removeLocalCall } from '@/lib/live-outbox'
import { CallRecorder } from '@/components/call-recorder'
import { CallWorkspace } from '@/components/call-workspace'
import { JobCard } from '@/components/job-card'
import type { Job } from '@/types'

export default function Home() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [recordingBusy, setRecordingBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const activeJob = jobs.find(j => j.id === activeId) ?? null

  const needle = query.trim().toLowerCase()
  const visibleJobs = jobs.filter(j => {
    if (!needle) return true
    return (
      j.originalName.toLowerCase().includes(needle) ||
      (j.text ?? '').toLowerCase().includes(needle)
    )
  })

  // Load history on mount
  useEffect(() => {
    fetch('/api/transcriptions')
      .then(r => r.json())
      .then((data: Job[]) => { if (Array.isArray(data)) setJobs(data) })
      .catch(() => {})
  }, [])

  const reloadJobs = useCallback(async () => {
    try {
      const res = await fetch('/api/transcriptions')
      const data = (await res.json()) as Job[]
      if (Array.isArray(data)) setJobs(data)
    } catch {}
  }, [])

  // Envia (ou retoma) a transcrição. Quando a Groq limita, o servidor devolve o job
  // como "paused", com o progresso salvo, e o card passa a oferecer "Retomar".
  const transcribe = useCallback(
    async (payload: { fileRef: string; originalName: string } | { pendingId: string }) => {
      const res = await fetch('/api/transcriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      const job = (await res.json()) as Job
      if (!res.ok && res.status !== 202) throw new Error(job.error ?? 'Erro ao transcrever o arquivo')

      const replacedId = 'pendingId' in payload ? payload.pendingId : job.id
      setJobs(prev => [job, ...prev.filter(j => j.id !== replacedId && j.id !== job.id)])
      setActiveId(job.id)
    },
    [],
  )

  const handleUpload = useCallback(async (file: File) => {
    setUploadError(null)
    setUploading(true)

    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      })
      const saved = (await res.json().catch(() => ({}))) as { fileRef?: string; error?: string }
      if (!res.ok || !saved.fileRef) throw new Error(saved.error ?? 'Não foi possível enviar o arquivo')
      await transcribe({ fileRef: saved.fileRef, originalName: file.name })
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Erro desconhecido')
      await reloadJobs() // o servidor pode ter salvo progresso antes da requisição cair
    } finally {
      setUploading(false)
    }
  }, [transcribe, reloadJobs])

  const handleResume = useCallback(async (id: string) => {
    setUploadError(null)
    setUploading(true)
    try {
      await transcribe({ pendingId: id })
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Erro desconhecido')
      await reloadJobs()
    } finally {
      setUploading(false)
    }
  }, [transcribe, reloadJobs])

  const handleRecorded = useCallback((job: Job) => {
    setJobs(prev => [job, ...prev.filter(j => j.id !== job.id)])
    setActiveId(job.id)
    void reloadJobs()
  }, [reloadJobs])

  const handleAnalyzed = useCallback((job: Job) => {
    setJobs(prev => prev.map(item => item.id === job.id ? job : item))
  }, [])

  const handleDelete = useCallback(async (id: string) => {
    const res = await fetch(`/api/transcriptions/${id}`, { method: 'DELETE' })
    if (!res.ok) return
    await removeLocalCall(id).catch(() => {})
    window.dispatchEvent(new Event('live-outbox-changed'))
    setJobs(prev => prev.filter(j => j.id !== id))
    setActiveId(prev => (prev === id ? null : prev))
  }, [])

  return (
    <div className="flex min-h-screen flex-col bg-white">
      {/* Header */}
      <header className="border-b border-orange-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="text-base font-semibold text-gray-900">Transcritor</h1>
              <p className="text-xs text-gray-400">Transcrição de áudio e vídeo</p>
            </div>
          </div>
          {uploading && (
            <div className="flex items-center gap-2 text-xs" style={{ color: '#ff3211' }}>
              <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full" style={{ backgroundColor: '#ff3211' }} />
              Transcrevendo...
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 md:flex-row md:p-6">
        {/* Sidebar */}
        <aside className="flex w-full min-w-0 shrink-0 flex-col md:w-72 gap-3">
          <CallRecorder disabled={uploading} onFinished={handleRecorded} onBusyChange={setRecordingBusy} />
          <LiveRecovery disabled={uploading || recordingBusy} onFinished={handleRecorded} />
          <UploadZone onUpload={handleUpload} disabled={uploading || recordingBusy} />

          {uploadError && (
            <p className="rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-xs" style={{ color: '#ff3211' }}>
              {uploadError}
            </p>
          )}

          {jobs.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="px-1 text-xs font-medium text-gray-400">Histórico</p>
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Buscar por nome ou texto"
                className="rounded-lg border border-orange-200 bg-white px-3 py-2 text-xs text-gray-700 outline-none focus:border-orange-400"
              />
              {visibleJobs.length === 0 && (
                <p className="px-1 text-xs text-gray-400">Nada encontrado.</p>
              )}
              {visibleJobs.map(job => (
                <JobCard
                  key={job.id}
                  job={job}
                  active={job.id === activeId}
                  onClick={() => setActiveId(job.id)}
                />
              ))}
            </div>
          )}
        </aside>

        {/* Main content */}
        <div className="flex flex-1 flex-col gap-4 min-w-0">
          {activeJob ? (
            ['completed', 'partial'].includes(activeJob.status) ? (
              <CallWorkspace
                key={activeJob.id}
                job={activeJob}
                onAnalyzed={handleAnalyzed}
                onDelete={() => handleDelete(activeJob.id)}
              />
            ) : activeJob.status === 'paused' ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-12 text-center">
                <p className="text-sm font-medium text-amber-700">Transcrição pausada</p>
                <p className="max-w-sm text-xs text-amber-600">{activeJob.error}</p>
                <div className="mt-2 flex gap-2">
                  <button
                    onClick={() => handleResume(activeJob.id)}
                    disabled={uploading || recordingBusy}
                    className="rounded-lg px-4 py-2 text-xs font-medium text-white transition disabled:opacity-50"
                    style={{ backgroundColor: '#ff3211' }}
                  >
                    Retomar
                  </button>
                  <button
                    onClick={() => handleDelete(activeJob.id)}
                    disabled={uploading || recordingBusy}
                    className="rounded-lg border border-amber-300 px-4 py-2 text-xs font-medium text-amber-700 transition hover:bg-amber-100 disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-red-100 bg-red-50 p-12 text-center">
                <p className="text-sm font-medium text-red-600">Falhou ao processar</p>
                <p className="max-w-sm text-xs text-red-400">{activeJob.error}</p>
                <button
                  onClick={() => handleDelete(activeJob.id)}
                  className="mt-2 rounded-lg border border-red-200 px-4 py-2 text-xs font-medium text-red-500 hover:bg-red-100 transition"
                >
                  Remover
                </button>
              </div>
            )
          ) : uploading ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-2xl border border-orange-200 bg-white p-12 text-center">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-orange-200" style={{ borderTopColor: '#ff3211' }} />
              <p className="text-sm font-medium text-gray-700">Enviando e transcrevendo...</p>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-orange-200 p-12">
              <p className="text-sm text-gray-400">
                {jobs.length === 0
                  ? 'Arraste um arquivo para começar'
                  : 'Selecione uma transcrição no histórico'}
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
