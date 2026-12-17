import 'server-only'

import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { CONFIG } from './config'

// Postgres completo rodando dentro do Node (PGlite), salvo em data/db. Nada para instalar.
// Em `next dev` os módulos recarregam: a instância fica no globalThis para nunca abrir o banco duas vezes.
const globalForDb = globalThis as unknown as { transcritorDb?: PGlite }

function db(): PGlite {
  if (!globalForDb.transcritorDb) {
    mkdirSync(CONFIG.DATA_DIR, { recursive: true })
    globalForDb.transcritorDb = new PGlite(path.join(CONFIG.DATA_DIR, 'db'))
  }
  return globalForDb.transcritorDb
}

/** Template com parâmetros seguros: sql`SELECT * FROM jobs WHERE id = ${id}`. */
export async function sql<T = Record<string, unknown>>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): Promise<{ rows: T[] }> {
  const text = strings.reduce((query, part, i) => query + (i ? `$${i}` : '') + part, '')
  return db().query<T>(text, values)
}
