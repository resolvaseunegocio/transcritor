import assert from 'node:assert/strict'
import test from 'node:test'

import { looksEnglish } from '../lib/language.ts'

test('detecta resumo em inglês', () => {
  assert.equal(
    looksEnglish('Discusses content strategy for solar energy topics, focusing on B2B leads and cost reduction. Highlights current blog performance and plans to create new articles.'),
    true,
  )
})

test('não acusa português com termos técnicos em inglês', () => {
  assert.equal(
    looksEnglish('A reunião tratou de SEO, B2B e a estratégia de conteúdo para o blog, com foco em redução de custo e novos artigos sobre energia solar.'),
    false,
  )
})

test('amostras curtas não são classificadas', () => {
  assert.equal(looksEnglish('Kick-off meeting'), false)
})
