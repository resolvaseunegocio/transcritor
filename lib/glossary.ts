/**
 * GLOSSÁRIO — edite este arquivo com os nomes do SEU contexto.
 *
 * Ele vai para dois lugares:
 * 1. Para o Whisper (transcrição), que passa a escrever esses nomes do jeito certo.
 * 2. Para a análise com IA, que corrige grafias parecidas e sabe quem é quem.
 *
 * Os valores abaixo são só exemplos. Troque pelos nomes da sua equipe, clientes e empresa,
 * ou deixe as listas vazias para não usar glossário.
 */
export const PEOPLE: ReadonlyArray<{ name: string; role: string }> = [
  { name: 'Ana', role: 'exemplo: sócia, cuida do comercial' },
  { name: 'Bruno', role: 'exemplo: cliente, da Empresa Exemplo' },
]

export const ORGANIZATIONS: ReadonlyArray<string> = ['Minha Empresa', 'Empresa Exemplo']

/** Grafias que a transcrição costuma errar e a forma certa: [errado, certo]. */
export const KNOWN_MISSPELLINGS: ReadonlyArray<[string, string]> = [
  ['Minha Impresa', 'Minha Empresa'],
]

// ---------------------------------------------------------------------------------------------
// Daqui para baixo não precisa mexer.

const names = [...PEOPLE.map(person => person.name), ...ORGANIZATIONS]

/**
 * Contexto para o Whisper: uma frase curta e natural com a grafia certa dos nomes. Precisa ficar
 * abaixo do limite de 224 tokens do parâmetro "prompt"; com glossário vazio, nenhum prompt é enviado.
 */
export const WHISPER_PROMPT = names.length ? `Reunião com ${names.join(', ')}.` : ''

/** Regra comum a todas as análises. */
export const GLOSSARY_RULE = names.length
  ? [
      'Nomes corretos (use exatamente esta grafia):',
      ...PEOPLE.map(person => `- ${person.name}: ${person.role}.`),
      ...(ORGANIZATIONS.length ? [`- Empresas: ${ORGANIZATIONS.join(', ')}.`] : []),
      'A transcrição automática erra nomes. Quando uma palavra soar parecida com um desses nomes no contexto, escreva o nome correto' +
        (KNOWN_MISSPELLINGS.length
          ? ` (${KNOWN_MISSPELLINGS.map(([wrong, right]) => `"${wrong}" → "${right}"`).join(', ')})`
          : '') +
        '. Isso não autoriza adivinhar quem disse cada frase: o nome de quem fala só vale quando a conversa deixa claro.',
    ].join('\n')
  : ''

function comparable(text: string): string {
  return text.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
}

/**
 * Com trecho em silêncio, o Whisper às vezes "repete" o próprio prompt. Texto que é só um
 * pedaço do prompt é descartado.
 */
export function isPromptEcho(text: string): boolean {
  const said = comparable(text)
  return Boolean(WHISPER_PROMPT) && said.length > 0 && comparable(WHISPER_PROMPT).includes(said)
}
