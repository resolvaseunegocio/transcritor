import type { Analysis } from '../types'

/** Mantém cada chamada abaixo do teto de 8K TPM, incluindo prompt, schema e resposta. */
export const ANALYSIS_CHUNK_MAX_CHARS = 16_000

const NON_SPEECH_MARKER = /[\[(](?:música|music|silêncio|silence|inaudível|ininteligível|ruído|noise|aplausos?)[\])]/giu
const DISCOURSE_FILLER = /(?:\s|^)(?:né(?:\s*[,.!?]+)?|tá ligado\s*\?)(?=\s|$)/giu
const TRANSCRIPTION_ARTIFACTS = [
  /^legendas? (?:pela comunidade|por) /iu,
  /^amara\.org$/iu,
  /^inscreva-se no canal[.!]?$/iu,
]

function sentenceKey(sentence: string): string {
  return sentence
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Compacta somente ruído mecânico para a análise. O texto salvo da transcrição não é alterado.
 * Evita filtragem semântica: decisões e contexto continuam presentes mesmo quando informais.
 */
export function compactTranscriptForAnalysis(text: string): string {
  const normalized = text
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(NON_SPEECH_MARKER, ' ')
    .replace(DISCOURSE_FILLER, ' ')
    .replace(/\b(\p{L}+)(?:[\s,]+\1){2,}\b/giu, '$1')
    .replace(/\s+/g, ' ')
    .trim()

  const sentences = normalized.split(/(?<=[.!?])\s+/u).filter(Boolean)
  const seen = new Set<string>()
  const compacted: string[] = []
  for (const sentence of sentences) {
    const key = sentenceKey(sentence)
    if (!key || TRANSCRIPTION_ARTIFACTS.some(pattern => pattern.test(key))) continue
    // Recapitulações curtas podem ser legítimas; só remove duplicatas de conteúdo substancial.
    if (key.length >= 24 && seen.has(key)) continue
    if (key.length >= 24) seen.add(key)
    compacted.push(sentence.trim())
  }
  return compacted.join(' ')
}

export function splitTranscriptForAnalysis(text: string, maxChars = ANALYSIS_CHUNK_MAX_CHARS): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const chunks: string[] = []
  let current = ''
  for (const word of words) {
    if (word.length > maxChars) {
      if (current) chunks.push(current)
      for (let offset = 0; offset < word.length; offset += maxChars) {
        chunks.push(word.slice(offset, offset + maxChars))
      }
      current = ''
      continue
    }
    if (current && current.length + word.length + 1 > maxChars) {
      chunks.push(current)
      current = word
    } else {
      current += `${current ? ' ' : ''}${word}`
    }
  }
  if (current) chunks.push(current)
  return chunks
}

function unique(items: Array<string | undefined>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of items) {
    const item = raw?.trim()
    if (!item) continue
    const key = item.toLocaleLowerCase('pt-BR')
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function joinText(items: Array<string | undefined>, separator = '\n\n') {
  return unique(items).join(separator)
}

export function mergeAnalyses(parts: Analysis[]): Analysis {
  if (parts.length === 1) return parts[0]
  const typeCounts = new Map<NonNullable<Analysis['meeting_type']>, number>()
  for (const part of parts) {
    if (part.meeting_type && part.meeting_type !== 'other') {
      typeCounts.set(part.meeting_type, (typeCounts.get(part.meeting_type) ?? 0) + 1)
    }
  }
  const meetingType = [...typeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'other'
  return {
    meeting_type: meetingType,
    objective: parts.find(part => part.objective?.trim())?.objective?.trim() ?? '',
    participants: unique(parts.flatMap(part => part.participants ?? [])),
    summary: joinText(parts.map(part => part.summary), ' '),
    action_items: unique(parts.flatMap(part => part.action_items)),
    decisions: unique(parts.flatMap(part => part.decisions)),
    next_steps: unique(parts.flatMap(part => part.next_steps)),
    internal_notes: joinText(parts.map(part => part.internal_notes)),
    problems: unique(parts.flatMap(part => part.problems ?? [])),
    insights: unique(parts.flatMap(part => part.insights ?? [])),
  }
}

/** Headers da Groq usam formatos como "7.66s", "1m2s" ou "250ms". */
export function parseRateLimitResetMs(value: string | null): number | null {
  if (!value) return null
  const milliseconds = value.match(/^(\d+(?:\.\d+)?)ms$/)
  if (milliseconds) return Math.ceil(Number(milliseconds[1]))
  const match = value.match(/^(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/)
  if (!match || (!match[1] && !match[2])) return null
  return Math.ceil(Number(match[1] ?? 0) * 60_000 + Number(match[2] ?? 0) * 1000)
}

export function estimatedRequestTokens(text: string): number {
  // Estimativa conservadora para português; a margem cobre instruções, schema e até 1,2 mil tokens de saída.
  return Math.ceil(text.length / 3) + 1_700
}

/**
 * Mantém só nomes de pessoas. O modelo às vezes devolve frases ("Não há nomes citados") ou
 * grupos genéricos ("Equipe de design") na lista de participantes.
 */
export function cleanParticipantNames(names: string[] | undefined): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names ?? []) {
    const name = raw.trim()
    const key = name.toLocaleLowerCase('pt-BR')
    if (!name || name.split(/\s+/).length > 4 || /[.:;!?]/.test(name)) continue
    if (/^(n[aã]o|nenhum|sem|equipe|time|grupo|participantes?|desconhecid|cliente$)/i.test(name)) continue
    if (seen.has(key)) continue
    seen.add(key)
    result.push(name)
  }
  return result
}
