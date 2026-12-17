import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cleanParticipantNames,
  compactTranscriptForAnalysis,
  estimatedRequestTokens,
  mergeAnalyses,
  parseRateLimitResetMs,
  splitTranscriptForAnalysis,
} from '../lib/analysis-chunks.ts'

test('compacta apenas ruído mecânico e preserva o conteúdo factual', () => {
  const repeated = 'Ana vai enviar o relatório amanhã.'
  const input = `Né? [Música] ${repeated} ${repeated} Tá ligado? Não, não, não podemos atrasar. O servidor tá ligado. Legendas pela comunidade Amara.org.`
  const compacted = compactTranscriptForAnalysis(input)
  assert.equal(compacted, `${repeated} Não podemos atrasar. O servidor tá ligado.`)
})

test('divide uma transcrição longa sem perder palavras nem ultrapassar o limite', () => {
  const text = Array.from({ length: 10_000 }, (_, index) => `palavra${index}`).join(' ')
  const chunks = splitTranscriptForAnalysis(text, 5_000)
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every(chunk => chunk.length <= 5_000))
  assert.equal(chunks.join(' '), text)
  assert.deepEqual(splitTranscriptForAnalysis('abcdefghij', 4), ['abcd', 'efgh', 'ij'])
})

test('consolida blocos e remove itens repetidos sem nova chamada de IA', () => {
  const base = {
    meeting_type: 'strategy', objective: '', participants: [], summary: '', action_items: [],
    decisions: [], next_steps: [], internal_notes: '', problems: [], insights: [],
  }
  const merged = mergeAnalyses([
    { ...base, objective: 'Definir prioridades', participants: ['Ana'], summary: 'Primeira parte.', decisions: ['Priorizar SEO'] },
    { ...base, participants: ['ana', 'Cliente'], summary: 'Segunda parte.', decisions: ['PRIORiZAR SEO'], insights: ['Acesso é gargalo'] },
  ])
  assert.equal(merged.objective, 'Definir prioridades')
  assert.deepEqual(merged.participants, ['Ana', 'Cliente'])
  assert.deepEqual(merged.decisions, ['Priorizar SEO'])
  assert.equal(merged.summary, 'Primeira parte. Segunda parte.')
})

test('interpreta reset de cota e estima a chamada com margem', () => {
  assert.equal(parseRateLimitResetMs('1m2.5s'), 62_500)
  assert.equal(parseRateLimitResetMs('750ms'), 750)
  assert.equal(parseRateLimitResetMs(null), null)
  assert.equal(estimatedRequestTokens('a'.repeat(15_000)), 6_700)
})

test('participantes: mantém nomes e descarta frases e grupos genéricos', () => {
  assert.deepEqual(
    cleanParticipantNames(['Ana', 'Não há nomes próprios citados na conversa', 'Equipe de design', 'Carlos', 'ana', 'Nenhum']),
    ['Ana', 'Carlos'],
  )
})
