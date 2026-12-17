'use client'

import { useCallback, useEffect, useState } from 'react'
import { LOCAL_OWNER, backupBlob, listBackupSessions, removeBackupSession, type BackupKind, type BackupSession } from '@/lib/live-outbox'

type Props = { refreshKey: number }

const LABEL: Record<BackupKind, string> = { mic: 'microfone', tab: 'aba' }

// Cópia de segurança do áudio bruto de cada call gravada neste navegador (as 4 mais recentes).
export function AudioBackups({ refreshKey }: Props) {
  const [sessions, setSessions] = useState<BackupSession[]>([])
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async (): Promise<BackupSession[] | null> => {
    try {
      const email = LOCAL_OWNER
      return await listBackupSessions(email)
    } catch {
      return null
    }
  }, [])

  const refresh = useCallback(async () => {
    const found = await load()
    if (found) setSessions(found)
  }, [load])

  useEffect(() => {
    let cancelled = false
    void load().then(found => { if (!cancelled && found) setSessions(found) })
    return () => { cancelled = true }
  }, [load, refreshKey])

  const download = async (session: BackupSession, kind: BackupKind) => {
    setMessage(null)
    const type = session.ext === 'm4a' ? 'audio/mp4' : 'audio/webm'
    const blob = await backupBlob(session.sessionId, kind, type).catch(() => null)
    if (!blob || blob.size < 2048) {
      setMessage(`Sem áudio do ${LABEL[kind]} nesta gravação.`)
      return
    }
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${session.name.replace(/[^a-zA-Z0-9_-]+/g, '-')}-${LABEL[kind]}.${session.ext}`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  if (sessions.length === 0) return null

  return (
    <details className="rounded-lg border border-orange-100 bg-orange-50/40 px-3 py-2 text-xs text-gray-600">
      <summary className="cursor-pointer font-medium text-gray-700">Backup do áudio das últimas calls</summary>
      <p className="mt-1 text-gray-500">Cópia bruta guardada só neste navegador. Se a transcrição falhar, baixe e envie como arquivo.</p>
      {sessions.map(session => (
        <div key={session.sessionId} className="mt-2 flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{session.name}</span>
          <button onClick={() => void download(session, 'mic')} className="underline">Microfone</button>
          <button onClick={() => void download(session, 'tab')} className="underline">Aba</button>
          <button
            onClick={async () => { await removeBackupSession(session.sessionId).catch(() => {}); void refresh() }}
            className="text-gray-400 underline"
          >
            Apagar
          </button>
        </div>
      ))}
      {message && <p className="mt-2 text-red-500">{message}</p>}
    </details>
  )
}
