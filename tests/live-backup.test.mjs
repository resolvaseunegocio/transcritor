import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import 'fake-indexeddb/auto'

function loadOutbox() {
  const source = readFileSync(new URL('../lib/live-outbox.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  new Function('exports', outputText)(exports)
  return exports
}

test('backup chunks are reassembled in order and kept per kind', async () => {
  const o = loadOutbox()
  await o.saveBackupSession({ sessionId: 's1', owner: 'a@x.com', name: 'Call 1', startedAt: 1, ext: 'webm' })
  await o.saveBackupChunk('s1', 'mic', 1, new Blob(['BB']))
  await o.saveBackupChunk('s1', 'mic', 0, new Blob(['AA']))
  await o.saveBackupChunk('s1', 'tab', 0, new Blob(['TT']))
  const mic = await o.backupBlob('s1', 'mic', 'audio/webm')
  assert.equal(await mic.text(), 'AABB')
  assert.equal(await (await o.backupBlob('s1', 'tab', 'audio/webm')).text(), 'TT')
  assert.equal(await o.backupBlob('s1', 'mic', 'audio/webm').then(b => b.type), 'audio/webm')
  assert.equal(await o.backupBlob('missing', 'mic', 'audio/webm'), null)
})

test('prune keeps only the most recent sessions of an owner and deletes their chunks', async () => {
  const o = loadOutbox()
  for (let i = 1; i <= 6; i++) {
    await o.saveBackupSession({ sessionId: `p${i}`, owner: 'dono@x.com', name: `C${i}`, startedAt: i, ext: 'webm' })
    await o.saveBackupChunk(`p${i}`, 'mic', 0, new Blob(['x']))
  }
  await o.saveBackupSession({ sessionId: 'other', owner: 'outro@x.com', name: 'O', startedAt: 0, ext: 'webm' })
  await o.pruneBackups('dono@x.com', 4)
  const kept = (await o.listBackupSessions('dono@x.com')).map(s => s.sessionId)
  assert.deepEqual(kept, ['p6', 'p5', 'p4', 'p3'])
  assert.equal(await o.backupBlob('p1', 'mic', 'audio/webm'), null)
  assert.ok(await o.backupBlob('p6', 'mic', 'audio/webm'))
  assert.equal((await o.listBackupSessions('outro@x.com')).length, 1)
})

test('removing a session deletes its backup chunks', async () => {
  const o = loadOutbox()
  await o.saveBackupSession({ sessionId: 'r1', owner: 'r@x.com', name: 'R', startedAt: 1, ext: 'webm' })
  await o.saveBackupChunk('r1', 'mic', 0, new Blob(['x']))
  await o.saveBackupChunk('r1', 'tab', 0, new Blob(['y']))
  await o.removeBackupSession('r1')
  assert.equal(await o.backupBlob('r1', 'mic', 'audio/webm'), null)
  assert.equal(await o.backupBlob('r1', 'tab', 'audio/webm'), null)
  assert.equal((await o.listBackupSessions('r@x.com')).length, 0)
})
