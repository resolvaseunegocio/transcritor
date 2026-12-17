'use client'

import { useRef, useState, useCallback } from 'react'

const ACCEPTED = ['.mp3', '.mov', '.mp4', '.m4a', '.wav', '.mkv', '.avi', '.webm']

type Props = {
  onUpload: (file: File) => void
  disabled?: boolean
}

export function UploadZone({ onUpload, disabled }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  const handleFile = useCallback(
    (file: File | undefined) => {
      if (!file || disabled) return
      onUpload(file)
    },
    [onUpload, disabled],
  )

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragging(false)
      handleFile(e.dataTransfer.files[0])
    },
    [handleFile],
  )

  return (
    <div
      onClick={() => !disabled && inputRef.current?.click()}
      onDragOver={e => { e.preventDefault(); if (!disabled) setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={[
        'flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-8 py-16 text-center transition-colors cursor-pointer select-none',
        disabled ? 'pointer-events-none opacity-50' : '',
      ].join(' ')}
      style={{
        borderColor: dragging ? '#ff3211' : '#fed7aa',
        backgroundColor: dragging ? '#fef3c7' : '#fffbf0',
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED.join(',')}
        className="hidden"
        onChange={e => handleFile(e.target.files?.[0])}
      />

      <svg
        className="h-10 w-10"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        style={{ color: '#ff3211' }}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"
        />
      </svg>

      <div>
        <p className="text-sm font-medium text-gray-700">
          Arraste um arquivo ou clique para selecionar
        </p>
        <p className="mt-1 text-xs text-gray-500">
          {ACCEPTED.join(', ')}
        </p>
      </div>
    </div>
  )
}
