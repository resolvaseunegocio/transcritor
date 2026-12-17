import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { File } from 'node:buffer'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'

const require = createRequire(import.meta.url)
function load(file, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  const resolve = name => {
    if (name in dependencies) return dependencies[name]
    if (name.startsWith('node:')) return require(name)
    throw new Error(`Unexpected dependency: ${name}`)
  }
  // Compile the real handlers, replacing only external services and the SQL transport.
  new Function('require', 'exports', ...Object.keys(globals), outputText)(resolve, exports, ...Object.values(globals))
  return exports
}

async function fixture(t) {
  const db = new PGlite()
  t.after(() => db.close())
  const sql = (strings, ...values) => db.query(strings.reduce((s, part, i) => s + (i ? `$${i}` : '') + part, ''), values)
  const store = load('lib/job-store.ts', { './db': { sql } })
  const finalize = load('lib/finalize.ts', {
    './job-store': store, './ai-service': { analyzeTranscription: async () => null },
  })
  const fileRef = 'file:00000000-0000-4000-8000-000000000000.mp3'
  const id = await store.createPending('call.mp3', fileRef)
  const deleted = []
  return { db, store, finalize, fileRef, id, deleted }
}

function uploadRoute(f, transcribeAudio, readUpload = async () => Buffer.from('audio')) {
  return load('app/api/transcriptions/route.ts', {
    '@/lib/storage': { deleteUpload: async ref => f.deleted.push(ref), isUploadRef: ref => ref.startsWith('file:'), readUpload },
    '@/lib/job-store': f.store,
    '@/lib/groq': { transcribeAudio },
    '@/lib/audio': { compressAudioForGroq: async () => ({ chunks: [Buffer.from('a'), Buffer.from('b')], filename: 'audio.mp3' }) },
    '@/lib/finalize': f.finalize,
  })
}
const resume = id => new Request('http://localhost/api/transcriptions', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pendingId: id }),
})

const sampleAnalysis = {
  meeting_type: 'strategy',
  objective: 'Definir prioridades',
  participants: ['Ana'],
  summary: 'Resumo factual',
  action_items: ['Enviar relatório'],
  decisions: ['Priorizar SEO'],
  next_steps: ['Revisar em uma semana'],
  internal_notes: '',
  problems: ['Acesso pendente'],
  insights: ['Conteúdo antigo ainda converte'],
}

test('temporary failure keeps audio and chunks; resume skips saved work; repeated finish returns same job', async t => {
  const f = await fixture(t)
  let calls = 0
  const first = uploadRoute(f, async () => {
    if (++calls === 2) throw new Error('Temporary service failure')
    return { text: 'first', durationSeconds: 60 }
  })
  const failed = await first.POST(resume(f.id))
  assert.equal(failed.status, 202)
  assert.equal((await failed.json()).status, 'paused')
  assert.equal((await f.store.listPendingChunks(f.id)).length, 1)
  assert.equal((await f.store.getPending(f.id)).source, f.fileRef)
  assert.deepEqual(f.deleted, [])
  let resumedCalls = 0
  const second = uploadRoute(f, async () => { resumedCalls++; return { text: 'second', durationSeconds: 60 } })
  const completed = await (await second.POST(resume(f.id))).json()
  assert.equal(completed.id, f.id)
  assert.equal(completed.text, 'first second')
  assert.equal(resumedCalls, 1)
  assert.equal(await f.store.getPending(f.id), null)
  assert.deepEqual(await f.store.listPendingChunks(f.id), [])
  assert.deepEqual(f.deleted, [f.fileRef])
  assert.deepEqual(await (await second.POST(resume(f.id))).json(), completed)
  assert.equal(resumedCalls, 1)
  assert.equal((await f.store.listJobs()).length, 1)
})

test('concurrent acquisition has one winner; active processing cannot be cancelled', async t => {
  const { store, id } = await fixture(t)
  const attempts = await Promise.allSettled([store.acquirePending(id), store.acquirePending(id)])
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(attempts.filter(r => r.status === 'rejected').length, 1)
  await assert.rejects(store.deletePending(id), store.PendingBusyError)
  assert.ok(await store.getPending(id))
})

test('analysis is explicit, has one concurrent winner, and a saved result is reused without another provider call', async t => {
  const f = await fixture(t)
  const pendingLease = await f.store.acquirePending(f.id)
  await f.store.savePendingChunk(pendingLease, 0, 'meeting transcript', 60)
  await f.store.completePending(pendingLease, 'meeting transcript', 60, null)

  const reservations = await Promise.all([f.store.acquireJobAnalysis(f.id), f.store.acquireJobAnalysis(f.id)])
  assert.equal(reservations.filter(Boolean).length, 1)
  await f.store.releaseJobAnalysis(reservations.find(Boolean))

  let calls = 0
  const meetingAnalysis = load('lib/meeting-analysis.ts', {
    'server-only': {},
    './ai-service': { analyzeTranscription: async () => { calls++; return sampleAnalysis } },
    './job-store': f.store,
  })
  const route = load('app/api/transcriptions/[id]/analyze/route.ts', {
    '@/lib/meeting-analysis': meetingAnalysis,
  })
  const request = () => new Request(`http://localhost/api/transcriptions/${f.id}/analyze`, { method: 'POST' })
  const context = { params: Promise.resolve({ id: f.id }) }

  const first = await route.POST(request(), context)
  const second = await route.POST(request(), context)
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(calls, 1)
  assert.deepEqual((await second.json()).analysis, sampleAnalysis)
})

test('expired owner cannot write, finalize, or release a replacement lease', async t => {
  const { store, db, id } = await fixture(t)
  const old = await store.acquirePending(id)
  await db.query(`UPDATE pending_uploads SET lease_until = now() - interval '1 second' WHERE id = $1`, [id])
  const current = await store.acquirePending(id)
  await assert.rejects(store.savePendingChunk(old, 0, 'stale'), store.PendingBusyError)
  await assert.rejects(store.completePending(old, 'stale', 1, null), store.PendingBusyError)
  await store.releasePending(old)
  await assert.rejects(store.acquirePending(id), store.PendingBusyError)
  await store.savePendingChunk(current, 0, 'valid', 1)
  assert.equal((await store.listPendingChunks(id))[0].text, 'valid')
})

test('failed final insert rolls back deletion of pending upload and chunks', async t => {
  const { store, id } = await fixture(t)
  const lease = await store.acquirePending(id)
  await store.savePendingChunk(lease, 0, 'preserved', 1)
  await assert.rejects(store.completePending(lease, 'preserved', -1, null))
  assert.ok(await store.getPending(id))
  assert.equal((await store.listPendingChunks(id))[0].text, 'preserved')
  assert.equal(await store.getJob(id), null)
})

test('finalization refuses missing upload segments', async t => {
  const { store, finalize, id } = await fixture(t)
  const lease = await store.acquirePending(id)
  await store.savePendingChunk(lease, 1, 'second', 1)
  await assert.rejects(finalize.finalizePending(lease, 2), /trechos pendentes/)
  assert.ok(await store.getPending(id))
})

test('simultaneous resume does not call transcription provider', async t => {
  const f = await fixture(t)
  const lease = await f.store.acquirePending(f.id)
  let calls = 0
  const route = uploadRoute(f, async () => { calls++; throw new Error('must not run') })
  assert.equal((await route.POST(resume(f.id))).status, 409)
  assert.equal(calls, 0)
  await f.store.releasePending(lease)
})

test('failed audio read preserves pending source', async t => {
  const f = await fixture(t)
  const route = uploadRoute(f, async () => assert.fail('must not transcribe'), async () => { throw new Error('disk unavailable') })
  assert.equal((await route.POST(resume(f.id))).status, 202)
  assert.ok(await f.store.getPending(f.id))
  assert.deepEqual(f.deleted, [])
  const lease = await f.store.acquirePending(f.id)
  await f.store.releasePending(lease)
})

test('duplicate live segment reuses text without another provider call', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('live call', 'live:')
  let calls = 0
  const route = load('app/api/live/[id]/segment/route.ts', {
    '@/lib/job-store': f.store,
    '@/lib/groq': { transcribeAudio: async () => { calls++; return { text: 'hello', durationSeconds: 60 } }, RateLimitError: class extends Error {} },
  }, { File })
  const send = () => {
    const form = new FormData()
    form.set('idx', '0')
    form.set('file', new File([new Uint8Array(4096)], 'segment.webm'))
    return route.POST(new Request('http://localhost/api/live/segment', { method: 'POST', body: form }), { params: Promise.resolve({ id }) })
  }
  assert.equal((await send()).status, 200)
  assert.equal((await send()).status, 200)
  assert.equal(calls, 1)
})

test('live finish waits for an active segment and repeated finish returns the same result', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('live', 'live:')
  const lease = await f.store.acquirePending(id)
  await f.store.savePendingChunk(lease, 0, 'saved', 60)
  const route = load('app/api/live/[id]/finish/route.ts', {
    '@/lib/job-store': f.store, '@/lib/finalize': f.finalize,
  })
  const finish = () => route.POST(new Request('http://localhost/finish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedChunks: 1 }) }), { params: Promise.resolve({ id }) })
  assert.equal((await finish()).status, 409)
  await f.store.releasePending(lease)
  const first = await (await finish()).json()
  const second = await (await finish()).json()
  assert.equal(first.id, id)
  assert.equal(first.status, 'completed')
  assert.deepEqual(first, second)
  assert.equal((await f.store.listJobs()).filter(job => job.id === id).length, 1)
})

test('explicit cancellation deletes both the pending record and its saved chunks', async t => {
  const { store, id } = await fixture(t)
  const lease = await store.acquirePending(id)
  await store.savePendingChunk(lease, 0, 'saved', 60)
  await store.releasePending(lease)
  await store.deletePending(id)
  assert.equal(await store.getPending(id), null)
  assert.deepEqual(await store.listPendingChunks(id), [])
})

test('lost database acknowledgement after commit returns the completed job', async t => {
  const f = await fixture(t)
  const original = f.store.completePending
  f.store.completePending = async (...args) => {
    await original(...args)
    throw new Error('connection lost after commit')
  }
  const route = uploadRoute(f, async () => ({ text: 'saved', durationSeconds: 1 }))
  const res = await route.POST(resume(f.id))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).id, f.id)
  assert.equal(await f.store.getPending(f.id), null)
  assert.equal((await f.store.listJobs()).length, 1)
})

test('live with missing middle or final segment remains partial, then completes after recovery', async t => {
  const { store, finalize } = await fixture(t)
  const id = await store.createPending('call', 'live:')
  const lease = await store.acquirePending(id)
  await store.savePendingChunk(lease, 0, 'first', 60)
  await store.savePendingChunk(lease, 2, 'third', 60)
  const partial = await finalize.finalizePending(lease, 4)
  assert.equal(partial.status, 'partial')
  assert.match(partial.text, /Trechos 2–2 ausentes/)
  assert.match(partial.text, /Trechos 4–4 ausentes/)
  assert.equal((await store.listJobs()).find(j => j.id === id).status, 'partial')
  assert.ok(await store.getPending(id))
  await store.savePendingChunk(lease, 1, 'second', 60)
  await store.savePendingChunk(lease, 3, 'fourth', 60)
  const result = await finalize.finalizePending(lease)
  assert.equal(result.status, 'completed')
  assert.equal(result.text, 'first second third fourth')
  assert.equal(result.id, partial.id)
  assert.equal(await store.getPending(id), null)
})

test('unconfirmed live ending never presents saved prefix as complete', async t => {
  const { store, finalize } = await fixture(t)
  const id = await store.createPending('interrupted', 'live:')
  const lease = await store.acquirePending(id)
  await store.savePendingChunk(lease, 0, 'prefix', 60)
  const job = await finalize.finalizePending(lease)
  assert.equal(job.status, 'partial')
  assert.match(job.text, /Encerramento não confirmado/)
  assert.ok(await store.getPending(id))
})

test('zero saved live segments are retained as partial when audio is still expected', async t => {
  const { store, finalize } = await fixture(t)
  const id = await store.createPending('offline', 'live:')
  const lease = await store.acquirePending(id)
  assert.equal((await finalize.finalizePending(lease, 2)).status, 'partial')
  assert.ok(await store.getPending(id))
})

test('partial TXT has a clear warning and missing-segment markers', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('partial', 'live:')
  const lease = await f.store.acquirePending(id)
  await f.store.savePendingChunk(lease, 0, 'saved', 60)
  await f.finalize.finalizePending(lease, 2)
  const route = load('app/api/transcriptions/[id]/download/route.ts', { '@/lib/job-store': f.store })
  const res = await route.GET(new Request('http://localhost/download'), { params: Promise.resolve({ id }) })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.match(text, /^TRANSCRIÇÃO PARCIAL/)
  assert.match(text, /Trechos 2–2 ausentes/)
})

test('local audio survives module reload, is isolated by owner, and is removed only explicitly', async () => {
  const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb')
  const globals = { indexedDB: new IDBFactory(), IDBKeyRange }
  const first = load('lib/live-outbox.ts', {}, globals)
  await first.saveLocalCall({ id: 'call-a', owner: 'a@example.com', name: 'A', expected: 2, ended: true })
  await first.saveLocalCall({ id: 'call-b', owner: 'b@example.com', name: 'B', expected: 1, ended: true })
  await first.saveLocalSegment({ sessionId: 'call-a', idx: 1, blob: new Blob(['second']), ext: 'webm' })
  await first.saveLocalSegment({ sessionId: 'call-a', idx: 0, blob: new Blob(['first']), ext: 'webm' })
  await first.saveLocalSegment({ sessionId: 'call-b', idx: 0, blob: new Blob(['other']), ext: 'webm' })
  const reloaded = load('lib/live-outbox.ts', {}, globals)
  assert.deepEqual((await reloaded.listLocalCalls('a@example.com')).map(c => c.id), ['call-a'])
  const segments = await reloaded.listLocalSegments('call-a')
  assert.deepEqual(segments.map(s => s.idx), [0, 1])
  assert.equal(await segments[1].blob.text(), 'second')
  await reloaded.removeLocalSegment('call-a', 0)
  assert.equal((await reloaded.listLocalSegments('call-a')).length, 1)
  await reloaded.removeLocalCall('call-a')
  assert.deepEqual(await reloaded.listLocalSegments('call-a'), [])
  assert.equal((await reloaded.listLocalCalls('b@example.com')).length, 1)
  assert.equal((await reloaded.listLocalSegments('call-b')).length, 1)
})

test('live provider rate-limit waits cannot exceed the request budget', async () => {
  let calls = 0
  const groq = load('lib/groq.ts', {
    './config': { CONFIG: { GROQ_API_KEY: 'test', GROQ_MODEL: 'test', LANGUAGE: 'pt' } },
    './glossary': load('lib/glossary.ts'),
  }, {
    fetch: async () => { calls++; return new Response('try again in 2m', { status: 429 }) },
  })
  await assert.rejects(groq.transcribeAudio(Buffer.from('audio'), 'segment.webm', 80_000), groq.RateLimitError)
  assert.equal(calls, 1)
})

test('whisper receives the glossary and drops a silent echo of it', async () => {
  const glossary = load('lib/glossary.ts')
  const sent = []
  const replies = ['Ana, você fecha a proposta do Bruno hoje?', glossary.WHISPER_PROMPT]
  const groq = load('lib/groq.ts', {
    './config': { CONFIG: { GROQ_API_KEY: 'test', GROQ_MODEL: 'test', LANGUAGE: 'pt' } },
    './glossary': glossary,
  }, {
    fetch: async (_url, init) => {
      sent.push(init.body.get('prompt'))
      return Response.json({ text: replies.shift(), duration: 5 })
    },
  })
  assert.equal((await groq.transcribeAudio(Buffer.from('audio'), 'a.webm')).text, 'Ana, você fecha a proposta do Bruno hoje?')
  assert.equal((await groq.transcribeAudio(Buffer.from('audio'), 'b.webm')).text, '')
  assert.deepEqual(sent, [glossary.WHISPER_PROMPT, glossary.WHISPER_PROMPT])
})

test('header-only live segment is stored as empty text without calling the provider', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('live call', 'live:')
  let calls = 0
  const route = load('app/api/live/[id]/segment/route.ts', {
    '@/lib/job-store': f.store,
    '@/lib/groq': { transcribeAudio: async () => { calls++; return { text: 'x', durationSeconds: 1 } }, RateLimitError: class extends Error {} },
  }, { File })
  const form = new FormData()
  form.set('idx', '0')
  form.set('file', new File([new Uint8Array(110)], 'segment.webm'))
  const res = await route.POST(new Request('http://localhost/api/live/segment', { method: 'POST', body: form }), { params: Promise.resolve({ id }) })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).text, '')
  assert.equal(calls, 0)
  assert.equal((await f.store.listPendingChunks(id)).length, 1)
})

test('provider rejecting the media is a permanent 422, not a retryable 502', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('live call', 'live:')
  const route = load('app/api/live/[id]/segment/route.ts', {
    '@/lib/job-store': f.store,
    '@/lib/groq': { transcribeAudio: async () => { throw new Error('Groq API retornou 400: {"code":"invalid_media_file"}') }, RateLimitError: class extends Error {} },
  }, { File })
  const form = new FormData()
  form.set('idx', '0')
  form.set('file', new File([new Uint8Array(4096)], 'segment.webm'))
  const res = await route.POST(new Request('http://localhost/api/live/segment', { method: 'POST', body: form }), { params: Promise.resolve({ id }) })
  assert.equal(res.status, 422)
  assert.equal((await res.json()).permanent, true)
  assert.equal((await f.store.listPendingChunks(id)).length, 0)
})

test('live call with no speech at all is stored as failed, not completed', async t => {
  const f = await fixture(t)
  const id = await f.store.createPending('call vazia', 'live:')
  const lease = await f.store.acquirePending(id)
  await f.store.savePendingChunk(lease, 0, '', 0)
  await f.store.savePendingChunk(lease, 1, '', 0)
  const job = await f.finalize.finalizePending(lease, 2)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /Nenhum áudio/)
  assert.equal((await f.store.listPendingChunks(id)).length, 0)
})
