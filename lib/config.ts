import path from 'node:path'

export const CONFIG = {
  GROQ_API_KEY: process.env.GROQ_API_KEY ?? '',
  GROQ_MODEL: process.env.GROQ_MODEL ?? 'whisper-large-v3-turbo',
  GROQ_ANALYSIS_MODEL: process.env.GROQ_ANALYSIS_MODEL ?? 'openai/gpt-oss-20b',
  LANGUAGE: process.env.WHISPER_LANGUAGE ?? 'pt',
  /** Onde ficam o banco, os áudios enviados e as transcrições. Padrão: ./data */
  DATA_DIR: path.resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR ?? path.join(process.cwd(), 'data')),
} as const
