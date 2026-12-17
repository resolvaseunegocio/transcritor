const ENGLISH = new Set([
  'the', 'and', 'of', 'to', 'in', 'is', 'are', 'for', 'with', 'on', 'that', 'this', 'it', 'as', 'be', 'by',
  'from', 'at', 'an', 'or', 'their', 'its', 'which', 'discusses', 'mentions', 'highlights', 'focusing',
  'plans', 'current', 'new', 'improve', 'about', 'also', 'will', 'has', 'have', 'was', 'were',
])
const PORTUGUESE = new Set([
  'de', 'da', 'do', 'das', 'dos', 'que', 'e', 'o', 'a', 'os', 'as', 'para', 'com', 'não', 'uma', 'um',
  'em', 'no', 'na', 'nos', 'nas', 'por', 'se', 'foi', 'são', 'sobre', 'como', 'mais', 'ao', 'à', 'ou',
])

/**
 * Heurística barata (sem nova chamada de IA) para detectar texto em inglês onde se esperava
 * português. Só decide com amostra mínima, para não acusar nomes próprios ou termos soltos.
 */
export function looksEnglish(text: string): boolean {
  const words = text.toLocaleLowerCase('pt-BR').match(/[\p{L}']+/gu) ?? []
  if (words.length < 12) return false
  let english = 0
  let portuguese = 0
  for (const word of words) {
    if (ENGLISH.has(word)) english++
    if (PORTUGUESE.has(word)) portuguese++
  }
  return english / words.length > 0.18 && english > portuguese
}
