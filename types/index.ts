export type TranscriptionStatus = 'completed' | 'failed' | 'paused' | 'partial'

export type Analysis = {
  meeting_type?: 'onboarding' | 'followup' | 'strategy' | 'commercial' | 'training' | 'review' | 'other'
  objective?: string
  participants?: string[]
  summary: string
  action_items: string[]
  decisions: string[]
  next_steps: string[]
  internal_notes?: string
  problems?: string[]
  insights?: string[]
}

export type Job = {
  id: string
  originalName: string
  status: TranscriptionStatus
  createdAt: string
  durationSeconds?: number
  text?: string
  analysis?: Analysis
  error?: string
}
