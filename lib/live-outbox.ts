/** Sem login: todo áudio salvo no navegador pertence ao mesmo dono. */
export const LOCAL_OWNER = 'local'

// Áudio local separado por dono. Só removemos um trecho depois de o servidor
// confirmar que o texto foi salvo. Não usa localStorage (limite pequeno para áudio).
export type LocalCall = { id: string; owner: string; name: string; expected: number; ended: boolean }
export type LocalSegment = { sessionId: string; idx: number; blob: Blob; ext: string }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('transcritor-live-outbox', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('calls')) db.createObjectStore('calls', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('segments')) db.createObjectStore('segments', { keyPath: ['sessionId', 'idx'] })
      if (!db.objectStoreNames.contains('backupSessions')) db.createObjectStore('backupSessions', { keyPath: 'sessionId' })
      if (!db.objectStoreNames.contains('backupChunks')) db.createObjectStore('backupChunks', { keyPath: ['sessionId', 'kind', 'idx'] })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode)
      const request = action(tx)
      tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Não foi possível salvar o áudio neste navegador.'))
    })
  } finally { db.close() }
}

export async function saveLocalCall(call: LocalCall) {
  await transaction(['calls'], 'readwrite', tx => tx.objectStore('calls').put(call))
}
export async function saveLocalSegment(segment: LocalSegment) {
  await transaction(['segments'], 'readwrite', tx => tx.objectStore('segments').put(segment))
}
export async function listLocalCalls(owner: string): Promise<LocalCall[]> {
  const calls = await transaction<LocalCall[]>(['calls'], 'readonly', tx => tx.objectStore('calls').getAll())
  return calls.filter(call => call.owner === owner)
}
export async function listLocalSegments(sessionId: string): Promise<LocalSegment[]> {
  const segments = await transaction<LocalSegment[]>(['segments'], 'readonly', tx => tx.objectStore('segments').getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER])))
  return segments.sort((a, b) => a.idx - b.idx)
}
export async function removeLocalSegment(sessionId: string, idx: number) {
  await transaction(['segments'], 'readwrite', tx => tx.objectStore('segments').delete([sessionId, idx]))
}
export async function removeLocalCall(sessionId: string) {
  await transaction(['calls', 'segments'], 'readwrite', tx => {
    tx.objectStore('segments').delete(IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]))
    return tx.objectStore('calls').delete(sessionId)
  })
}

// Backup contínuo: o áudio bruto do microfone e da aba, gravados em arquivos separados e
// guardados no navegador, sem passar pela mixagem usada para a transcrição ao vivo.
export type BackupKind = 'mic' | 'tab'
export type BackupSession = { sessionId: string; owner: string; name: string; startedAt: number; ext: string }

export async function saveBackupSession(session: BackupSession) {
  await transaction(['backupSessions'], 'readwrite', tx => tx.objectStore('backupSessions').put(session))
}
export async function saveBackupChunk(sessionId: string, kind: BackupKind, idx: number, blob: Blob) {
  await transaction(['backupChunks'], 'readwrite', tx => tx.objectStore('backupChunks').put({ sessionId, kind, idx, blob }))
}
export async function listBackupSessions(owner: string): Promise<BackupSession[]> {
  const sessions = await transaction<BackupSession[]>(['backupSessions'], 'readonly', tx => tx.objectStore('backupSessions').getAll())
  return sessions.filter(s => s.owner === owner).sort((a, b) => b.startedAt - a.startedAt)
}
export async function backupBlob(sessionId: string, kind: BackupKind, type: string): Promise<Blob | null> {
  const chunks = await transaction<{ idx: number; blob: Blob }[]>(['backupChunks'], 'readonly', tx =>
    tx.objectStore('backupChunks').getAll(IDBKeyRange.bound([sessionId, kind, 0], [sessionId, kind, Number.MAX_SAFE_INTEGER])))
  if (!chunks.length) return null
  return new Blob(chunks.sort((a, b) => a.idx - b.idx).map(c => c.blob), { type })
}
export async function removeBackupSession(sessionId: string) {
  await transaction(['backupSessions', 'backupChunks'], 'readwrite', tx => {
    for (const kind of ['mic', 'tab']) {
      tx.objectStore('backupChunks').delete(IDBKeyRange.bound([sessionId, kind, 0], [sessionId, kind, Number.MAX_SAFE_INTEGER]))
    }
    return tx.objectStore('backupSessions').delete(sessionId)
  })
}
// Mantém só os backups mais recentes para não encher o disco do computador.
export async function pruneBackups(owner: string, keep: number) {
  const sessions = await listBackupSessions(owner)
  for (const old of sessions.slice(keep)) await removeBackupSession(old.sessionId)
}
