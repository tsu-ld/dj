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
  readonly pitch: number
  readonly wet: number
}

export const EFFECT_PRESETS: Readonly<Record<EffectMode, EffectPreset>> = {
  original: { mode: 'original', rate: 1, pitch: 1, wet: 0 },
  nightcore: { mode: 'nightcore', rate: 1.3, pitch: 1, wet: 0 },
  slowed: { mode: 'slowed', rate: 0.85, pitch: 1, wet: 0.44 },
  chipmunk: { mode: 'chipmunk', rate: 1, pitch: 1.5, wet: 0 },
}
