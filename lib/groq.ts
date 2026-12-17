import { CONFIG } from './config'
import { WHISPER_PROMPT, isPromptEcho } from './glossary'

export type TranscriptionResult = {
  text: string
  durationSeconds?: number
}

const MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  mpeg: 'audio/mpeg',
  mpga: 'audio/mpeg',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  webm: 'audio/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
}

export class RateLimitError extends Error {
  constructor(public retryAfterSeconds: number) {
    super(`Limite horário da Groq atingido. Tente novamente em ~${Math.ceil(retryAfterSeconds / 60)} min.`)
  }
}

const MAX_RATE_LIMIT_RETRIES = 3
const MAX_RATE_LIMIT_WAIT_SECONDS = 180

function parseRetryAfterSeconds(detail: string): number | null {
  const match = detail.match(/try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?/i)
  if (!match || (!match[1] && !match[2] && !match[3])) return null
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function transcribeAudio(buffer: Buffer, filename: string, timeoutMs = 240_000): Promise<TranscriptionResult> {
  if (!CONFIG.GROQ_API_KEY) {
    throw new Error('Chave da Groq não configurada: crie o arquivo .env.local com GROQ_API_KEY (veja o README).')
  }

  const deadline = Date.now() + timeoutMs
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  const mimeType = MIME_TYPES[ext] ?? 'application/octet-stream'

  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Tempo de transcrição esgotado. Tente novamente.')
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename)
    form.append('model', CONFIG.GROQ_MODEL)
    form.append('language', CONFIG.LANGUAGE)
    form.append('response_format', 'verbose_json')
    // Grafia certa dos nomes do glossário (lib/glossary.ts).
    if (WHISPER_PROMPT) form.append('prompt', WHISPER_PROMPT)

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${CONFIG.GROQ_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(remaining),
    })

    if (!res.ok) {
      const detail = await res.text().catch(() => '')

      if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const waitSeconds = parseRetryAfterSeconds(detail) ?? 10
        if (waitSeconds > MAX_RATE_LIMIT_WAIT_SECONDS || Date.now() + (waitSeconds + 1) * 1000 >= deadline) {
          throw new RateLimitError(waitSeconds)
        }
        await sleep((waitSeconds + 1) * 1000)
        continue
      }

      if (res.status === 429) throw new RateLimitError(parseRetryAfterSeconds(detail) ?? 60)

      throw new Error(`Groq API retornou ${res.status}: ${detail.slice(0, 500)}`)
    }

    const data = (await res.json()) as { text: string; duration?: number }
    const text = data.text.trim()
    // Trecho em silêncio pode voltar só com o texto do prompt: não é fala.
    return { text: isPromptEcho(text) ? '' : text, durationSeconds: data.duration }
  }
}
