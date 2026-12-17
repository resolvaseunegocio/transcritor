import { completePending, listPendingChunks, getPending, getPendingJob, stopLive, type PendingLease } from './job-store'

export async function finalizePending(lease: PendingLease, expectedChunks?: number) {
  const chunks = await listPendingChunks(lease.id)
  const pending = await getPending(lease.id)
  if (pending?.source === 'live:') {
    await stopLive(lease, expectedChunks ?? null)
    const expected = pending.expectedChunks ?? expectedChunks
    if (expected === undefined || chunks.length !== expected || chunks.some((c, idx) => c.idx !== idx)) {
      const partial = await getPendingJob(lease.id)
      if (!partial) throw new Error('Sessão não encontrada')
      return partial
    }
    expectedChunks = expected
  }
  if (expectedChunks !== undefined && (
    chunks.length !== expectedChunks || chunks.some((c, idx) => c.idx !== idx)
  )) throw new Error('Ainda existem trechos pendentes de transcrição.')
  const text = chunks.map(c => c.text).join(' ').trim()
  const durationSeconds = chunks.reduce((sum, c) => sum + c.durationSeconds, 0)
  // A análise de texto é deliberadamente sob demanda: transcrever nunca consome essa cota.
  // Nenhuma fala captada: não é uma transcrição "concluída", é uma gravação sem áudio.
  if (!text) {
    return completePending(lease, '', durationSeconds, null, {
      status: 'failed',
      error: 'Nenhum áudio foi captado nesta gravação: o navegador gravou arquivos vazios ou sem fala.',
    })
  }
  return completePending(lease, text, durationSeconds, null)
}
