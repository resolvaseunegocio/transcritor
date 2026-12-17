'use client'

import { useCallback, useEffect, useState } from 'react'
import { LOCAL_OWNER, listLocalCalls, listLocalSegments, removeLocalCall, removeLocalSegment, type LocalCall } from '@/lib/live-outbox'
import type { Job } from '@/types'

export function LiveRecovery({ disabled, onFinished }: { disabled: boolean; onFinished: (job: Job) => void }) {
  const [calls, setCalls] = useState<LocalCall[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    const email = LOCAL_OWNER
    setCalls(await listLocalCalls(email))
  }, [])
  useEffect(() => {
    const update = () => { void refresh().catch(() => setError('Não foi possível consultar os áudios salvos neste navegador.')) }
    update()
    window.addEventListener('live-outbox-changed', update)
    return () => window.removeEventListener('live-outbox-changed', update)
  }, [refresh])

  const recover = async (call: LocalCall) => {
    setBusy(true)
    setError(null)
    try {
      // Uma segunda aba não deve finalizar uma gravação que ainda está em andamento.
      if (!navigator.locks) throw new Error('Este navegador não oferece recuperação segura entre abas. Use Chrome atualizado.')
      await navigator.locks.request(`live-call:${call.id}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Esta call ainda está aberta em outra aba. Encerre a gravação lá primeiro.')
        const existingRes = await fetch(`/api/transcriptions/${call.id}`)
        if (existingRes.ok) {
          const existing = await existingRes.json() as Job
          if (existing.status === 'completed' || existing.status === 'failed') {
            await removeLocalCall(call.id)
            onFinished(existing)
            return
          }
        }
        let interrupted: string | null = null
        let skipped = 0
        for (const segment of await listLocalSegments(call.id)) {
          const form = new FormData()
          form.set('idx', String(segment.idx))
          form.set('file', segment.blob, `segment.${segment.ext}`)
          try {
            const res = await fetch(`/api/live/${call.id}/segment`, { method: 'POST', body: form, signal: AbortSignal.timeout(90_000) })
            const data = await res.json().catch(() => null)
            if (res.status === 422 && data?.permanent) { skipped++; continue } // fica salvo localmente, não trava os demais
            if (!res.ok || typeof data?.text !== 'string') throw new Error(data?.error ?? 'Envio interrompido.')
            await removeLocalSegment(call.id, segment.idx)
          } catch (err) {
            interrupted = (err instanceof Error ? err.message : 'Envio interrompido.') + ' O áudio continua salvo neste navegador.'
            break
          }
        }
        const res = await fetch(`/api/live/${call.id}/finish`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(call.ended ? { expectedChunks: call.expected } : {}), signal: AbortSignal.timeout(30_000),
        })
        const job = await res.json() as Job
        if (!res.ok) throw new Error(job.error ?? 'Não foi possível finalizar. Tente novamente.')
        // Mantém também sessões parciais: a pessoa pode exportar os trechos disponíveis.
        if (job.status === 'completed' || job.status === 'failed') await removeLocalCall(call.id)
        onFinished(job)
        if (interrupted) setError(interrupted)
        else if (skipped) setError(`${skipped} trecho(s) de áudio estavam corrompidos ou vazios e foram pulados.`)
      })
      await refresh()
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível recuperar a call.') }
    finally { setBusy(false) }
  }

  if (!calls.length && !error) return null
  return <section className="min-w-0 rounded-2xl border border-amber-200 bg-amber-50 p-4">
    <h2 className="text-sm font-medium text-amber-800">Calls para recuperar</h2>
    <p className="mt-1 text-xs text-amber-700">Áudios salvos neste navegador. Mantenha esta aba aberta durante a recuperação.</p>
    {calls.map(call => <div key={call.id} className="mt-3 min-w-0">
      <p className="break-words text-xs text-gray-700">{call.name}</p>
      <button disabled={disabled || busy} onClick={() => void recover(call)} className="mt-2 min-h-11 w-full rounded-lg border border-amber-300 px-3 py-2 text-xs font-medium text-amber-800 disabled:opacity-50">
        {busy ? 'Recuperando...' : 'Recuperar transcrição'}
      </button>
      <button disabled={disabled || busy} onClick={() => {
        if (!window.confirm('Excluir os áudios locais desta call? Trechos ainda não enviados não poderão ser recuperados.')) return
        void removeLocalCall(call.id).then(refresh).catch(() => setError('Não foi possível excluir a cópia local.'))
      }} className="mt-1 min-h-11 w-full px-3 py-2 text-xs text-gray-600 disabled:opacity-50">Excluir cópia local</button>
    </div>)}
    {error && <p role="alert" className="mt-2 break-words text-xs text-red-600">{error}</p>}
  </section>
}
