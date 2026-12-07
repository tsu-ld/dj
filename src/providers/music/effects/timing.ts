import { SAMPLE_RATE } from './resampler.ts'

export const END_FADE_SOURCE_FRAMES = 300
export const GLIDE_FRAMES = Math.round(0.15 * SAMPLE_RATE)
export const CROSSFADE_FRAMES = Math.round(0.02 * SAMPLE_RATE)
export const TAIL_FRAMES = Math.round(1.0 * SAMPLE_RATE)
export const TAIL_FADE_FRAMES = Math.round(0.8 * SAMPLE_RATE)
export const RATE_STEP = 0.25 / GLIDE_FRAMES
export const WET_STEP = 0.32 / GLIDE_FRAMES
