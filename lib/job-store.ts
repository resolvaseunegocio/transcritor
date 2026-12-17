import { randomUUID } from 'node:crypto'
import { sql } from './db'
import type { Job, TranscriptionStatus, Analysis } from '../types'

type JobRow = {
  id: string
  original_name: string
  status: TranscriptionStatus
  duration_seconds: number | null
  text: string | null
  analysis: Analysis | null
  error: string | null
  created_at: string
}

function rowToJob(row: JobRow): Job {
  return {
    id: row.id,
    originalName: row.original_name,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    durationSeconds: row.duration_seconds ?? undefined,
    text: row.text ?? undefined,
    analysis: row.analysis ?? undefined,
    error: row.error ?? undefined,
  }
}

let tablesReady: Promise<unknown> | null = null

function ensureTables() {
  tablesReady ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        original_name TEXT NOT NULL,
        status TEXT NOT NULL,
        duration_seconds DOUBLE PRECISION CHECK (duration_seconds >= 0),
        text TEXT,
        analysis JSONB,
        error TEXT,
        analysis_lease_token UUID,
        analysis_lease_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS pending_uploads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        original_name TEXT NOT NULL,
        source TEXT NOT NULL,
        note TEXT,
        expected_chunks INTEGER,
        stopped BOOLEAN NOT NULL DEFAULT false,
        lease_token UUID,
        lease_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS pending_chunks (
        upload_id UUID NOT NULL,
        idx INTEGER NOT NULL,
        text TEXT NOT NULL,
        duration_seconds DOUBLE PRECISION,
        PRIMARY KEY (upload_id, idx)
      )
    `
  })().catch(err => {
    tablesReady = null
    throw err
  })
  return tablesReady
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function getJob(id: string): Promise<Job | null> {
  if (!UUID_RE.test(id)) return null
  await ensureTables()
  const { rows } = await sql<JobRow>`SELECT * FROM jobs WHERE id = ${id}`
  return rows[0] ? rowToJob(rows[0]) : null
}

export async function listJobs(): Promise<Job[]> {
  await ensureTables()
  const { rows } = await sql<JobRow>`SELECT * FROM jobs ORDER BY created_at DESC`
  const pending = await listPending()
  return [...pending, ...rows.map(rowToJob)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function deleteJob(id: string): Promise<void> {
  await ensureTables()
  await sql`DELETE FROM jobs WHERE id = ${id}`
}

export type AnalysisLease = { id: string; token: string; text: string }

/** Reserva a análise para que cliques simultâneos não gerem duas chamadas pagas. */
export async function acquireJobAnalysis(id: string): Promise<AnalysisLease | null> {
  if (!UUID_RE.test(id)) return null
  await ensureTables()
  const token = randomUUID()
  const { rows } = await sql<{ id: string; text: string }>`
    UPDATE jobs
    SET analysis_lease_token = ${token}, analysis_lease_until = now() + interval '8 minutes'
    WHERE id = ${id}
      AND status = 'completed'
      AND text IS NOT NULL
      AND analysis IS NULL
      AND (analysis_lease_until IS NULL OR analysis_lease_until < now())
    RETURNING id, text
  `
  return rows[0] ? { id: rows[0].id, token, text: rows[0].text } : null
}

/** Descarta a análise salva para permitir refazê-la; nunca durante uma análise em andamento. */
export async function clearJobAnalysis(id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false
  await ensureTables()
  const { rows } = await sql`
    UPDATE jobs SET analysis = NULL
    WHERE id = ${id} AND (analysis_lease_until IS NULL OR analysis_lease_until < now())
    RETURNING id
  `
  return rows.length > 0
}

export async function completeJobAnalysis(lease: AnalysisLease, analysis: Analysis): Promise<Job> {
  const { rows } = await sql<JobRow>`
    UPDATE jobs
    SET analysis = ${JSON.stringify(analysis)}, analysis_lease_token = NULL, analysis_lease_until = NULL
    WHERE id = ${lease.id} AND analysis_lease_token = ${lease.token} AND analysis_lease_until > now()
    RETURNING *
  `
  if (!rows[0]) throw new Error('A reserva da análise expirou. Tente novamente.')
  return rowToJob(rows[0])
}

export async function releaseJobAnalysis(lease: AnalysisLease): Promise<void> {
  await sql`
    UPDATE jobs SET analysis_lease_token = NULL, analysis_lease_until = NULL
    WHERE id = ${lease.id} AND analysis_lease_token = ${lease.token}
  `
}

// Uploads em andamento/pausados: guardam o arquivo e os pedaços já transcritos
// para que uma nova tentativa continue de onde parou sem gastar cota da Groq de novo.
// "source" é a referência do arquivo em data/uploads, ou "live:" para gravação ao vivo.

type PendingRow = {
  id: string
  original_name: string
  source: string
  note: string | null
  created_at: string
  expected_chunks: number | null
  stopped: boolean
}

async function pendingToJob(row: PendingRow): Promise<Job> {
  const chunks = row.stopped ? await listPendingChunks(row.id) : []
  const partial = row.stopped && row.source === 'live:'
  return {
    id: row.id,
    originalName: row.original_name,
    status: partial ? 'partial' : 'paused',
    text: partial ? livePartialText(chunks, row.expected_chunks) : undefined,
    createdAt: new Date(row.created_at).toISOString(),
    error:
      (partial ? 'Transcrição parcial. Há trechos ausentes ou o encerramento da gravação não foi confirmado. Recupere o áudio no navegador em que gravou.' : row.note) ??
      (row.source.startsWith('live:')
        ? 'Gravação interrompida. Clique em Retomar para gerar a transcrição com o que já foi capturado.'
        : undefined),
  }
}

export async function createPending(originalName: string, source: string): Promise<string> {
  await ensureTables()
  const { rows } = await sql<{ id: string }>`
    INSERT INTO pending_uploads (original_name, source)
    VALUES (${originalName}, ${source}) RETURNING id
  `
  return rows[0].id
}

export async function getPending(id: string): Promise<{ originalName: string; source: string; expectedChunks: number | null; stopped: boolean } | null> {
  if (!UUID_RE.test(id)) return null
  await ensureTables()
  const { rows } = await sql<PendingRow>`SELECT * FROM pending_uploads WHERE id = ${id}`
  return rows[0] ? { originalName: rows[0].original_name, source: rows[0].source, expectedChunks: rows[0].expected_chunks, stopped: rows[0].stopped } : null
}

export async function getPendingJob(id: string): Promise<Job | null> {
  if (!UUID_RE.test(id)) return null
  await ensureTables()
  const { rows } = await sql<PendingRow>`SELECT * FROM pending_uploads WHERE id = ${id}`
  return rows[0] ? pendingToJob(rows[0]) : null
}

async function listPending(): Promise<Job[]> {
  await ensureTables()
  const { rows } = await sql<PendingRow>`SELECT * FROM pending_uploads`
  return Promise.all(rows.map(pendingToJob))
}

export class PendingBusyError extends Error {
  constructor() { super('Esta transcrição já está sendo processada. Tente novamente em instantes.') }
}

export type PendingLease = { id: string; token: string }

// Prazo maior que o máximo das rotas (300s). Todas as escritas conferem o token:
// um processo antigo não consegue salvar/finalizar após outra tentativa assumir.
export async function acquirePending(id: string): Promise<PendingLease> {
  await ensureTables()
  const token = randomUUID()
  const { rows } = await sql`
    UPDATE pending_uploads SET lease_token = ${token}, lease_until = now() + interval '10 minutes'
    WHERE id = ${id} AND (lease_until IS NULL OR lease_until < now()) RETURNING id
  `
  if (!rows.length) throw new PendingBusyError()
  return { id, token }
}

export async function releasePending(lease: PendingLease): Promise<void> {
  await sql`UPDATE pending_uploads SET lease_token = NULL, lease_until = NULL
    WHERE id = ${lease.id} AND lease_token = ${lease.token}`
}

export async function setPendingNote(lease: PendingLease, note: string | null): Promise<void> {
  await sql`UPDATE pending_uploads SET note = ${note}
    WHERE id = ${lease.id} AND lease_token = ${lease.token} AND lease_until > now()`
}

export async function savePendingChunk(
  lease: PendingLease,
  idx: number,
  text: string,
  durationSeconds?: number,
): Promise<void> {
  const { rows } = await sql`
    WITH owned AS (
      UPDATE pending_uploads SET lease_until = lease_until
      WHERE id = ${lease.id} AND lease_token = ${lease.token} AND lease_until > now()
      RETURNING id
    )
    INSERT INTO pending_chunks (upload_id, idx, text, duration_seconds)
    SELECT id, ${idx}, ${text}, ${durationSeconds ?? null} FROM owned
    ON CONFLICT (upload_id, idx) DO UPDATE SET text = EXCLUDED.text, duration_seconds = EXCLUDED.duration_seconds
    RETURNING upload_id
  `
  if (!rows.length) throw new PendingBusyError()
}

export async function listPendingChunks(id: string): Promise<{ idx: number; text: string; durationSeconds: number }[]> {
  const { rows } = await sql<{ idx: number; text: string; duration_seconds: number | null }>`
    SELECT idx, text, duration_seconds FROM pending_chunks WHERE upload_id = ${id} ORDER BY idx
  `
  return rows.map(r => ({ idx: r.idx, text: r.text, durationSeconds: r.duration_seconds ?? 0 }))
}

// Um único statement: conclusão e remoção da pendência são confirmadas juntas.
export async function completePending(
  lease: PendingLease,
  text: string,
  duration: number,
  analysis: Analysis | null,
  outcome: { status: TranscriptionStatus; error?: string } = { status: 'completed' },
): Promise<Job> {
  const { rows } = await sql<JobRow>`
    WITH removed AS (
      DELETE FROM pending_uploads
      WHERE id = ${lease.id} AND lease_token = ${lease.token} AND lease_until > now()
      RETURNING id, original_name
    ), cleared AS (
      DELETE FROM pending_chunks WHERE upload_id IN (SELECT id FROM removed)
    )
    INSERT INTO jobs (id, original_name, status, duration_seconds, text, analysis, error)
    SELECT id, original_name, ${outcome.status}, ${duration}, ${text}, ${analysis ? JSON.stringify(analysis) : null}, ${outcome.error ?? null}
    FROM removed RETURNING *
  `
  if (!rows.length) {
    const completed = await getJob(lease.id)
    if (completed) return completed
    throw new PendingBusyError()
  }
  return rowToJob(rows[0])
}

export async function deletePending(id: string, lease?: PendingLease): Promise<void> {
  const { rows } = await sql`
    WITH removed AS (
      DELETE FROM pending_uploads WHERE id = ${id}
      AND (lease_until IS NULL OR lease_until < now() OR lease_token = ${lease?.token ?? null})
      RETURNING id
    ), cleared AS (
      DELETE FROM pending_chunks WHERE upload_id IN (SELECT id FROM removed)
    ) SELECT id FROM removed
  `
  if (!rows.length && await getPending(id)) throw new PendingBusyError()
}

export async function stopLive(lease: PendingLease, expected: number | null) {
  const { rows } = await sql`UPDATE pending_uploads
    SET stopped = true, expected_chunks = COALESCE(expected_chunks, ${expected})
    WHERE id = ${lease.id} AND lease_token = ${lease.token} AND lease_until > now()
    RETURNING id`
  if (!rows.length) throw new PendingBusyError()
}

function livePartialText(chunks: { idx: number; text: string }[], expected: number | null): string {
  const text: string[] = []
  let next = 0
  for (const chunk of chunks) {
    if (chunk.idx > next) text.push(`[Trechos ${next + 1}–${chunk.idx} ausentes]`)
    text.push(chunk.text)
    next = chunk.idx + 1
  }
  if (expected !== null && next < expected) text.push(`[Trechos ${next + 1}–${expected} ausentes]`)
  if (expected === null) text.push('[Encerramento não confirmado: podem faltar trechos no final.]')
  return text.join('\n\n')
}
