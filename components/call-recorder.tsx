'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { LOCAL_OWNER, saveLocalCall, saveLocalSegment, removeLocalSegment, removeLocalCall, saveBackupSession, saveBackupChunk, pruneBackups, type LocalCall } from '@/lib/live-outbox'
import { AudioBackups } from '@/components/audio-backups'
import type { Job } from '@/types'

const SEGMENT_MS = 60_000
const MAX_ATTEMPTS = 8
const MAX_RETRY_DELAY_MS = 60_000
const DEFAULT_RETRY_DELAY_MS = 10_000
const NEVER_HEARD_ALERT_S = 30 // sem nenhum som numa faixa desde o início
const SILENCE_ALERT_S = 45 // sem som em nenhuma faixa depois de já ter ouvido
const BACKUP_SLICE_MS = 5_000
const BACKUPS_KEPT = 4
const STOP_DEADLINE_MS = 3 * 60_000 // depois de parar, espera no máximo isso pelos trechos pendentes

type Props = {
  disabled?: boolean
  onFinished: (job: Job) => void
  onBusyChange?: (busy: boolean) => void
}

type Segment = { idx: number; blob: Blob; ext: string }

function pickMimeType(): { mimeType: string; ext: string } {
  const options = [
    { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
    { mimeType: 'audio/webm', ext: 'webm' },
    { mimeType: 'audio/mp4', ext: 'm4a' },
  ]
  return options.find(o => MediaRecorder.isTypeSupported(o.mimeType)) ?? { mimeType: '', ext: 'webm' }
}

function formatClock(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600)
  const m = Math.floor((totalSeconds % 3600) / 60)
  const s = totalSeconds % 60
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':')
}

export function CallRecorder({ disabled, onFinished, onBusyChange }: Props) {
  const [unsent, setUnsent] = useState<(Segment & { sessionId: string })[]>([])
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const releaseRecordingLock = useRef<(() => void) | null>(null)
  const localCall = useRef<LocalCall | null>(null)
  const saves = useRef<Promise<void>[]>([])
  const lastSegment = useRef<Promise<void>>(Promise.resolve())
  const [recording, setRecording] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [liveText, setLiveText] = useState<Record<number, string>>({})
  const [pendingSegments, setPendingSegments] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [alerts, setAlerts] = useState<Record<string, string>>({})
  const [levels, setLevels] = useState({ mic: 0, tab: 0 })
  const [backupsKey, setBackupsKey] = useState(0)

  const sessionId = useRef<string | null>(null)
  const streams = useRef<MediaStream[]>([])
  const audioCtx = useRef<AudioContext | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const rotateTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const levelTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const clockTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const nextIdx = useRef(0)
  const stopping = useRef(false)
  const queue = useRef<Segment[]>([])
  const draining = useRef<Promise<void> | null>(null)
  const stopRef = useRef<() => Promise<void>>(async () => {})
  const failedSegments = useRef(0)
  const deadline = useRef<number | null>(null)
  const wakeLock = useRef<WakeLockSentinel | null>(null)
  const active = useRef(false)
  const backupRecorders = useRef<MediaRecorder[]>([])
  const diag = useRef<Record<string, unknown> | null>(null)
  const peaks = useRef({ mic: 0, tab: 0 })
  const originalTitle = useRef<string | null>(null)

  // Tenta enviar o trecho algumas vezes. Devolve false se desistir (chave inválida, cota esgotada
  // por muito tempo ou prazo de encerramento vencido), para a gravação nunca ficar presa.
  const sendSegment = useCallback(async (segment: Segment): Promise<boolean> => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (deadline.current && Date.now() >= deadline.current) return false
      const form = new FormData()
      form.append('file', segment.blob, `segment.${segment.ext}`)
      form.append('idx', String(segment.idx))
      // O primeiro trecho leva o estado da captura para o log do servidor (diagnóstico de calls sem áudio).
      if (segment.idx === 0 && diag.current) form.append('diag', JSON.stringify({ ...diag.current, peaks: peaks.current, bytes: segment.blob.size }))
      const res = await fetch(`/api/live/${sessionId.current}/segment`, { method: 'POST', body: form, signal: AbortSignal.timeout(Math.max(1, Math.min(90_000, (deadline.current ?? Infinity) - Date.now()))) }).catch(() => null)

      if (res?.ok) {
        const data = (await res.json().catch(() => null)) as { text?: string } | null
        if (typeof data?.text !== 'string') return false
        await removeLocalSegment(sessionId.current!, segment.idx).catch(() => {})
        const text = data.text
        setLiveText(prev => ({ ...prev, [segment.idx]: text }))
        return true
      }

      let delay = DEFAULT_RETRY_DELAY_MS
      if (res?.status === 429) {
        const data = (await res.json().catch(() => null)) as { retryAfterSeconds?: number } | null
        if (data?.retryAfterSeconds) delay = Math.min(data.retryAfterSeconds * 1000, MAX_RETRY_DELAY_MS)
      } else if (res && res.status >= 400 && res.status < 500 && res.status !== 408) {
        return false // erro que repetir não resolve
      }

      if (deadline.current && Date.now() + delay > deadline.current) return false
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    return false
  }, [])

  const drain = useCallback((): Promise<void> => {
    if (draining.current) return draining.current
    const run = (async () => {
      try {
        while (queue.current.length > 0) {
          setPendingSegments(queue.current.length)
          const sent = await sendSegment(queue.current[0])
          if (!sent) {
            failedSegments.current++
            const segment = queue.current[0]
            setUnsent(prev => [...prev, { ...segment, sessionId: sessionId.current! }])
          }
          queue.current.shift()
        }
      } finally {
        setPendingSegments(0)
        draining.current = null
      }
    })()
    // Só guarda se ainda estiver rodando (o finally pode ter rodado de forma síncrona).
    if (queue.current.length > 0) draining.current = run
    return run
  }, [sendSegment])

  const startSegment = useCallback((stream: MediaStream, mime: { mimeType: string; ext: string }) => {
    const rec = new MediaRecorder(stream, mime.mimeType ? { mimeType: mime.mimeType } : undefined)
    const parts: Blob[] = []
    const idx = nextIdx.current++
    rec.ondataavailable = e => { if (e.data.size > 0) parts.push(e.data) }
    const call = localCall.current!
    const metadata = { ...call, expected: nextIdx.current }
    localCall.current = metadata
    const savedMetadata = saveLocalCall(metadata).catch(() => {
      setWarning('Não foi possível atualizar a recuperação local. Mantenha esta aba aberta.')
    })
    saves.current.push(savedMetadata)
    lastSegment.current = new Promise<void>(resolve => {
      rec.onstop = () => {
        const save = (async () => {
          if (parts.length > 0) {
            const segment = { idx, blob: new Blob(parts, { type: rec.mimeType }), ext: mime.ext }
            try { await saveLocalSegment({ ...segment, sessionId: call.id }) }
            catch { setWarning('Armazenamento local indisponível. Mantenha a aba aberta até o envio terminar.') }
            queue.current.push(segment)
            void drain()
          }
        })().finally(resolve)
        saves.current.push(save)
      }
    })
    saves.current.push(lastSegment.current)
    rec.start()
    recorder.current = rec
  }, [drain])

  const cleanup = useCallback(() => {
    if (rotateTimer.current) clearInterval(rotateTimer.current)
    if (clockTimer.current) clearInterval(clockTimer.current)
    if (levelTimer.current) clearInterval(levelTimer.current)
    backupRecorders.current.forEach(r => { if (r.state !== 'inactive') r.stop() })
    backupRecorders.current = []
    if (originalTitle.current !== null) { document.title = originalTitle.current; originalTitle.current = null }
    streams.current.forEach(s => s.getTracks().forEach(t => t.stop()))
    streams.current = []
    audioCtx.current?.close().catch(() => {})
    audioCtx.current = null
    active.current = false
    wakeLock.current?.release().catch(() => {})
    wakeLock.current = null
  }, [])

  useEffect(() => () => { cleanup(); releaseRecordingLock.current?.() }, [cleanup])

  // Avisa antes de fechar a aba no meio da gravação e recupera o bloqueio de repouso ao voltar à aba.
  useEffect(() => {
    if (!recording && !finishing) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault() }
    const reacquire = async () => {
      if (document.visibilityState === 'visible' && active.current && !wakeLock.current) {
        wakeLock.current = await navigator.wakeLock?.request('screen').catch(() => null) ?? null
      }
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('visibilitychange', reacquire)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', reacquire)
    }
  }, [recording, finishing])

  const start = useCallback(async () => {
    if (startingRef.current) return
    startingRef.current = true
    setStarting(true)
    onBusyChange?.(true)
    saves.current = []
    setError(null)
    setWarning(null)
    setAlerts({})
    setLevels({ mic: 0, tab: 0 })
    peaks.current = { mic: 0, tab: 0 }
    diag.current = null
    setLiveText({})
    failedSegments.current = 0
    deadline.current = null
    nextIdx.current = 0
    stopping.current = false
    queue.current = []

    try {
      // Áudio da aba (quem está do outro lado da reunião) + o seu microfone, misturados num só.
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      streams.current.push(display)
      if (display.getAudioTracks().length === 0) {
        throw new Error('Sem áudio da aba. Escolha a aba da reunião e marque "Compartilhar áudio da guia".')
      }

      const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(err => {
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          throw new Error(
            'Microfone bloqueado. Clique no ícone à esquerda do endereço, permita o Microfone para este site e tente de novo.',
          )
        }
        throw err
      })
      streams.current.push(mic)

      const ctx = new AudioContext()
      audioCtx.current = ctx
      const destination = ctx.createMediaStreamDestination()
      // Contextos de áudio podem nascer suspensos; suspenso = gravação sem som.
      if (ctx.state === 'suspended') await ctx.resume()
      const tabStream = new MediaStream(display.getAudioTracks())
      const analyserFor = (stream: MediaStream) => {
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        const source = ctx.createMediaStreamSource(stream)
        source.connect(destination)
        source.connect(analyser)
        return analyser
      }
      const micAnalyser = analyserFor(mic)
      const tabAnalyser = analyserFor(tabStream)

      const res = await fetch('/api/live', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      if (!res.ok) throw new Error('Não foi possível iniciar a sessão de gravação')
      const session = (await res.json()) as { id: string; name: string }
      sessionId.current = session.id
      const email = LOCAL_OWNER
      localCall.current = { id: session.id, name: session.name, owner: email, expected: 0, ended: false }
      if (!navigator.locks) throw new Error('Use um navegador com suporte à recuperação segura, como Chrome atualizado.')
      await new Promise<void>((resolve, reject) => {
        void navigator.locks.request(`live-call:${session.id}`, { ifAvailable: true }, async lock => {
          if (!lock) { reject(new Error('Esta gravação já está aberta em outra aba.')); return }
          await new Promise<void>(release => { releaseRecordingLock.current = release; resolve() })
        }).catch(reject)
      })
      await saveLocalCall(localCall.current)
      void navigator.storage?.persist?.().catch(() => false)

      // Se a pessoa clicar em "Parar de compartilhar" no Chrome, encerra a gravação.
      display.getVideoTracks()[0]?.addEventListener('ended', () => void stopRef.current())

      const mime = pickMimeType()
      startSegment(destination.stream, mime)
      // Cada trecho é um arquivo completo e independente, por isso troca o gravador a cada minuto.
      rotateTimer.current = setInterval(() => {
        recorder.current?.stop()
        startSegment(destination.stream, mime)
      }, SEGMENT_MS)

      active.current = true

      // Medidores + alarme: avisa na hora (tela, título da aba e som) se uma faixa não está captando.
      const micTrack = mic.getAudioTracks()[0]
      const tabTrack = display.getAudioTracks()[0]
      const trackInfo = (t?: MediaStreamTrack) => t && ({ label: t.label, readyState: t.readyState, muted: t.muted, enabled: t.enabled, settings: t.getSettings() })
      diag.current = {
        ctxState: ctx.state, sampleRate: ctx.sampleRate, mime: mime.mimeType,
        mic: trackInfo(micTrack), tab: trackInfo(tabTrack),
        visibility: document.visibilityState, ua: navigator.userAgent.slice(0, 160),
      }
      const samples = new Uint8Array(1024)
      const peakOf = (analyser: AnalyserNode) => {
        analyser.getByteTimeDomainData(samples)
        return samples.reduce((max, v) => Math.max(max, Math.abs(v - 128)), 0)
      }
      const beep = () => {
        try {
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          gain.gain.value = 0.15
          osc.frequency.value = 880
          osc.connect(gain).connect(ctx.destination)
          osc.start()
          osc.stop(ctx.currentTime + 0.35)
        } catch {}
      }
      const startedAt = Date.now()
      const heardAt: Record<'mic' | 'tab', number | null> = { mic: null, tab: null }
      const alerted = new Set<string>()
      const raise = (key: string, message: string) => {
        setAlerts(prev => (prev[key] === message ? prev : { ...prev, [key]: message }))
        if (!alerted.has(key)) {
          alerted.add(key)
          beep()
          originalTitle.current ??= document.title
          document.title = '⚠ SEM ÁUDIO - ' + originalTitle.current
        }
      }
      const clear = (key: string) => {
        alerted.delete(key)
        setAlerts(prev => { if (!(key in prev)) return prev; const { [key]: _removed, ...rest } = prev; return rest })
        if (alerted.size === 0 && originalTitle.current !== null) { document.title = originalTitle.current; originalTitle.current = null }
      }
      levelTimer.current = setInterval(() => {
        const now = Date.now()
        const level = { mic: peakOf(micAnalyser), tab: peakOf(tabAnalyser) }
        peaks.current = { mic: Math.max(peaks.current.mic, level.mic), tab: Math.max(peaks.current.tab, level.tab) }
        setLevels({ mic: Math.min(1, level.mic / 40), tab: Math.min(1, level.tab / 40) })
        for (const kind of ['mic', 'tab'] as const) {
          if (level[kind] > 2) { heardAt[kind] = now; clear(kind); clear('silence') }
        }
        const anyHeard = heardAt.mic !== null || heardAt.tab !== null
        const lastAny = Math.max(heardAt.mic ?? 0, heardAt.tab ?? 0)
        if (ctx.state !== 'running') raise('ctx', 'O áudio do navegador está pausado: a gravação pode estar vazia. Pare e comece de novo.')
        else clear('ctx')
        if (heardAt.mic === null && now - startedAt > NEVER_HEARD_ALERT_S * 1000) raise('mic', 'Nenhum som do SEU MICROFONE desde o início. Confira o microfone.')
        if (heardAt.tab === null && now - startedAt > NEVER_HEARD_ALERT_S * 1000) raise('tab', 'Nenhum som da ABA da reunião. Confira se marcou "Compartilhar áudio da guia".')
        if (anyHeard && now - lastAny > SILENCE_ALERT_S * 1000) raise('silence', `Sem nenhum som há mais de ${SILENCE_ALERT_S} segundos.`)
      }, 500)

      // Backup contínuo e independente: microfone e aba em arquivos separados, sem passar pela mixagem.
      void pruneBackups(email, BACKUPS_KEPT).catch(() => {})
      await saveBackupSession({ sessionId: session.id, owner: email, name: session.name, startedAt: Date.now(), ext: mime.ext }).catch(() => {})
      for (const [kind, stream] of [['mic', mic], ['tab', tabStream]] as const) {
        try {
          const rec = new MediaRecorder(stream, mime.mimeType ? { mimeType: mime.mimeType } : undefined)
          let chunkIdx = 0
          rec.ondataavailable = e => { if (e.data.size > 0) void saveBackupChunk(session.id, kind, chunkIdx++, e.data).catch(() => {}) }
          rec.start(BACKUP_SLICE_MS)
          backupRecorders.current.push(rec)
        } catch {}
      }

      // Impede o Mac de apagar a tela/entrar em repouso durante a call (best effort).
      wakeLock.current = await navigator.wakeLock?.request('screen').catch(() => null) ?? null

      setElapsed(0)
      clockTimer.current = setInterval(() => setElapsed(s => s + 1), 1000)
      setRecording(true)
    } catch (err) {
      cleanup()
      onBusyChange?.(false)
      releaseRecordingLock.current?.()
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setError('Compartilhamento da aba cancelado. Escolha a aba da reunião e marque "Compartilhar áudio da guia".')
      } else {
        setError(err instanceof Error ? err.message : 'Não foi possível iniciar a gravação')
      }
    }
    finally { startingRef.current = false; setStarting(false) }
  }, [cleanup, startSegment, onBusyChange])

  const stop = useCallback(async () => {
    if (stopping.current) return
    stopping.current = true
    setRecording(false)
    setFinishing(true)

    if (rotateTimer.current) clearInterval(rotateTimer.current)
    if (recorder.current?.state !== 'inactive') recorder.current?.stop()
    cleanup()
    deadline.current = Date.now() + STOP_DEADLINE_MS

    try {
      // Aguarda o evento real e a gravação no IndexedDB antes de finalizar.
      await lastSegment.current
      await Promise.all(saves.current)
      if (localCall.current) {
        localCall.current = { ...localCall.current, expected: nextIdx.current, ended: true }
        await saveLocalCall(localCall.current)
      }
      await drain()

      const res = await fetch(`/api/live/${sessionId.current}/finish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedChunks: nextIdx.current }), signal: AbortSignal.timeout(30_000) })
      if (res.status === 204) {
        setError('Nenhum áudio foi transcrito, então a gravação foi descartada.')
        return
      }
      const job = (await res.json()) as Job
      if (!res.ok) throw new Error(job.error ?? 'Erro ao finalizar a transcrição')
      if (failedSegments.current > 0) {
        setWarning(
          `${failedSegments.current} trecho(s) de 1 minuto não puderam ser transcritos (limite ou chave da Groq) e ficaram de fora do texto.`,
        )
      }
      if (job.status === 'completed') await removeLocalCall(sessionId.current!).catch(() => {})
      onFinished(job)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao finalizar a transcrição')
    } finally {
      setFinishing(false)
      onBusyChange?.(false)
      releaseRecordingLock.current?.()
      releaseRecordingLock.current = null
      window.dispatchEvent(new Event('live-outbox-changed'))
      setBackupsKey(k => k + 1)
    }
  }, [cleanup, drain, onFinished, onBusyChange])

  useEffect(() => { stopRef.current = stop }, [stop])

  const transcriptSoFar = Object.entries(liveText)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, text]) => text)
    .join(' ')

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-orange-200 bg-white p-4">
      {recording ? (
        <button
          onClick={() => void stop()}
          className="flex items-center justify-center gap-2 min-h-11 rounded-lg px-4 py-2 text-sm font-medium text-white"
          style={{ backgroundColor: '#ff3211' }}
        >
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-white" />
          Parar ({formatClock(elapsed)})
        </button>
      ) : (
        <button
          onClick={() => void start()}
          disabled={disabled || finishing || starting}
          className="min-h-11 rounded-lg border px-4 py-2 text-sm font-medium transition disabled:opacity-50"
          style={{ borderColor: '#ff3211', color: '#ff3211' }}
        >
          {starting ? 'Preparando...' : finishing ? 'Finalizando...' : 'Gravar call'}
        </button>
      )}

      {(recording || finishing) && pendingSegments > 0 && (
        <p className="text-xs text-gray-400">{pendingSegments} trecho(s) aguardando transcrição...</p>
      )}

      {unsent.length > 0 && <div className="min-w-0 text-xs text-amber-700">
        <p>Trechos não enviados: recupere abaixo ou baixe uma cópia.</p>
        {unsent.map(segment => <button key={`${segment.sessionId}:${segment.idx}`} className="min-h-11 px-2 py-2 underline" onClick={() => {
          const url = URL.createObjectURL(segment.blob)
          const link = document.createElement('a')
          link.href = url
          link.download = `call-${segment.sessionId}-trecho-${segment.idx + 1}.${segment.ext}`
          link.click()
          setTimeout(() => URL.revokeObjectURL(url), 60_000)
        }}>Baixar trecho {segment.idx + 1}</button>)}
      </div>}
      {recording && (
        <div className="flex flex-col gap-1">
          {(['mic', 'tab'] as const).map(kind => (
            <div key={kind} className="flex items-center gap-2 text-[11px] text-gray-500">
              <span className="w-20 shrink-0">{kind === 'mic' ? 'Microfone' : 'Áudio da aba'}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded bg-gray-100">
                <div className="h-full rounded bg-green-500 transition-[width] duration-200" style={{ width: `${Math.round(levels[kind] * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
      {recording && Object.values(alerts).map(message => (
        <p key={message} role="alert" className="rounded-md bg-red-600 px-2 py-1.5 text-xs font-semibold text-white">{message}</p>
      ))}
      {error && <p className="text-xs" style={{ color: '#ff3211' }}>{error}</p>}
      {warning && <p className="text-xs text-amber-600">{warning}</p>}

      {transcriptSoFar && (
        <p className="max-h-48 overflow-y-auto text-xs leading-relaxed text-gray-600">{transcriptSoFar}</p>
      )}

      <AudioBackups refreshKey={backupsKey} />
    </div>
  )
}
