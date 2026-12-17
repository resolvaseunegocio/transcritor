'use client'

import type { Job, TranscriptionStatus } from '@/types'

type Props = {
  job: Job
  active?: boolean
  onClick: () => void
}

const STATUS_LABEL: Record<TranscriptionStatus, string> = {
  completed: 'Concluído',
  failed: 'Falhou',
  paused: 'Pausado',
  partial: 'Parcial',
}

const STATUS_COLOR: Record<TranscriptionStatus, string> = {
  completed: 'text-green-600',
  failed: '',
  paused: 'text-amber-600',
  partial: 'text-amber-700',
}

export function JobCard({ job, active, onClick }: Props) {
  return (
    <button
      onClick={onClick}
      className={[
        'w-full rounded-xl border px-4 py-3 text-left transition',
        active
          ? 'bg-white text-gray-800'
          : 'border-orange-200 bg-white hover:border-orange-300 hover:bg-orange-50',
      ].join(' ')}
      style={active ? { borderColor: '#ff3211' } : {}}
    >
      <p className={['truncate text-sm font-medium', 'text-gray-800'].join(' ')}>
        {job.originalName}
      </p>

      <div className="mt-1.5 flex items-center gap-2">
        <span className={['shrink-0 text-xs', STATUS_COLOR[job.status]].join(' ')}>
          {STATUS_LABEL[job.status]}
        </span>
      </div>

      {job.status !== 'completed' && job.error && (
        <p className={'mt-1 truncate text-xs'} style={{ color: '#ff3211' }}>
          {job.error}
        </p>
      )}
    </button>
  )
}
