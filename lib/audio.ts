import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ffmpegPath from 'ffmpeg-static'

const GROQ_MAX_BYTES = 25 * 1024 * 1024
const CHUNK_SEGMENT_SECONDS = 40 * 60 // ~19.2MB a 64kbps, com margem de segurança

function runFfmpeg(args: string[]): Promise<void> {
  if (!ffmpegPath) {
    throw new Error('Binário do ffmpeg não encontrado')
  }

  return new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegPath as string, args)

    let stderr = ''
    proc.stderr.on('data', chunk => { stderr += chunk })
    proc.on('error', reject)
    proc.on('close', code => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg falhou (código ${code}): ${stderr.slice(-500)}`))
    })
  })
}

export async function compressAudioForGroq(buffer: Buffer, filename: string): Promise<{ chunks: Buffer[]; filename: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'transcritor-'))
  // O nome vem do cliente: nunca usar como caminho. Só a extensão (sanitizada) é aproveitada.
  const ext = path.extname(path.basename(filename)).replace(/[^.a-zA-Z0-9]/g, '').slice(0, 8)
  const inputPath = path.join(dir, `input${ext}`)
  const outputPath = path.join(dir, 'output.mp3')

  try {
    await writeFile(inputPath, buffer)

    await runFfmpeg([
      '-y',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-b:a', '64k',
      outputPath,
    ])

    const compressed = await readFile(outputPath)

    if (compressed.byteLength <= GROQ_MAX_BYTES) {
      return { chunks: [compressed], filename: 'audio.mp3' }
    }

    const chunkPattern = path.join(dir, 'chunk_%03d.mp3')
    await runFfmpeg([
      '-y',
      '-i', outputPath,
      '-f', 'segment',
      '-segment_time', String(CHUNK_SEGMENT_SECONDS),
      '-c', 'copy',
      chunkPattern,
    ])

    const files = (await readdir(dir))
      .filter(name => name.startsWith('chunk_') && name.endsWith('.mp3'))
      .sort()

    if (files.length === 0) {
      throw new Error('Falha ao dividir o áudio em partes menores')
    }

    const chunks = await Promise.all(files.map(name => readFile(path.join(dir, name))))

    return { chunks, filename: 'audio.mp3' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
