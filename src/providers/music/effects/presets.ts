import type { EffectMode } from '../../../ports/music.ts'

export interface ScheduledMode {
  readonly atFrame: number
  readonly mode: EffectMode
}

export interface EffectStreamOptions {
  readonly mode?: EffectMode
  readonly sourceOffsetSeconds?: number
  readonly schedule?: ReadonlyArray<ScheduledMode>
}

export interface EffectPreset {
  readonly mode: EffectMode
  readonly rate: number
  readonly wet: number
}

export const EFFECT_PRESETS: Readonly<Record<EffectMode, EffectPreset>> = {
  original: { mode: 'original', rate: 1, wet: 0 },
  nightcore: { mode: 'nightcore', rate: 1.25, wet: 0 },
  slowed: { mode: 'slowed', rate: 0.85, wet: 0.32 },
}
