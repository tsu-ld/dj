import { approach } from './output.ts'
import { RING_MASK } from './resampler.ts'
import { GLIDE_FRAMES } from './timing.ts'

export const PITCH_FRAMES = 2048
export const PITCH_HOP = 512
export const PITCH_SEARCH = 960
export const PITCH_LOOKAHEAD = PITCH_FRAMES * 2 + PITCH_SEARCH

const SEARCH_STEP = 8
const WINDOW = buildWindow()
const NORM = 0.45

function buildWindow(): Float32Array {
  const window = new Float32Array(PITCH_FRAMES)

  for (let frame = 0; frame < PITCH_FRAMES; frame++) {
    window[frame] = 0.5 - 0.5 * Math.cos((2 * Math.PI * frame) / PITCH_FRAMES)
  }

  return window
}

function sampleAt(buffer: Float32Array, position: number): number {
  const whole = Math.floor(position)
  const fraction = position - whole

  return (
    (buffer[whole & RING_MASK] ?? 0) * (1 - fraction) +
    (buffer[(whole + 1) & RING_MASK] ?? 0) * fraction
  )
}

export class PitchStage {
  readonly #accLeft = new Float32Array(PITCH_FRAMES)
  readonly #accRight = new Float32Array(PITCH_FRAMES)
  readonly #readyLeft = new Float32Array(PITCH_HOP)
  readonly #readyRight = new Float32Array(PITCH_HOP)
  readonly #out = new Float32Array(2)
  #readyIndex = PITCH_HOP
  #mix: number
  #target: number
  #ratio: number

  constructor(active: boolean, ratio: number) {
    this.#mix = active ? 1 : 0
    this.#target = this.#mix
    this.#ratio = ratio
  }

  get active(): boolean {
    return this.#mix > 0 || this.#target > 0
  }

  get mix(): number {
    return this.#mix
  }

  set(active: boolean, ratio: number): void {
    if (active && this.#mix <= 0) {
      this.#accLeft.fill(0)
      this.#accRight.fill(0)
      this.#readyLeft.fill(0)
      this.#readyRight.fill(0)
      this.#readyIndex = PITCH_HOP
    }

    this.#target = active ? 1 : 0
    this.#ratio = ratio
  }

  step(): void {
    this.#mix = approach(this.#mix, this.#target, 1 / GLIDE_FRAMES)
  }

  process(
    left: Float32Array,
    right: Float32Array,
    sourcePosition: number,
    dry: Float32Array,
  ): Float32Array {
    if (this.#mix <= 0) {
      return dry
    }

    if (this.#readyIndex >= PITCH_HOP) {
      this.#fill(left, right, sourcePosition)
    }

    const index = this.#readyIndex++
    const shiftedLeft = this.#readyLeft[index] ?? 0
    const shiftedRight = this.#readyRight[index] ?? 0

    if (this.#mix >= 1) {
      this.#out[0] = shiftedLeft
      this.#out[1] = shiftedRight

      return this.#out
    }

    const angle = (this.#mix * Math.PI) / 2
    const dryGain = Math.cos(angle)
    const shiftedGain = Math.sin(angle)

    this.#out[0] = (dry[0] ?? 0) * dryGain + shiftedLeft * shiftedGain
    this.#out[1] = (dry[1] ?? 0) * dryGain + shiftedRight * shiftedGain

    return this.#out
  }

  #fill(left: Float32Array, right: Float32Array, sourcePosition: number): void {
    const offset = this.#bestOffset(left, right, sourcePosition)
    const start = sourcePosition + offset

    for (let frame = 0; frame < PITCH_FRAMES; frame++) {
      const weight = WINDOW[frame] ?? 0
      const position = start + frame * this.#ratio

      this.#accLeft[frame] = (this.#accLeft[frame] ?? 0) + sampleAt(left, position) * weight
      this.#accRight[frame] = (this.#accRight[frame] ?? 0) + sampleAt(right, position) * weight
    }

    for (let frame = 0; frame < PITCH_HOP; frame++) {
      this.#readyLeft[frame] = (this.#accLeft[frame] ?? 0) * NORM
      this.#readyRight[frame] = (this.#accRight[frame] ?? 0) * NORM
    }

    this.#accLeft.copyWithin(0, PITCH_HOP)
    this.#accRight.copyWithin(0, PITCH_HOP)
    this.#accLeft.fill(0, PITCH_FRAMES - PITCH_HOP)
    this.#accRight.fill(0, PITCH_FRAMES - PITCH_HOP)
    this.#readyIndex = 0
  }

  #bestOffset(left: Float32Array, right: Float32Array, sourcePosition: number): number {
    let frameEnergy = 0

    for (let frame = 0; frame < PITCH_HOP; frame++) {
      const window = WINDOW[frame] ?? 0
      const value = this.#accLeft[frame] ?? 0

      frameEnergy += value * value * window * window
    }

    if (frameEnergy === 0) {
      return 0
    }

    let best = 0
    let bestScore = Number.NEGATIVE_INFINITY

    for (let offset = -PITCH_SEARCH; offset <= PITCH_SEARCH; offset += SEARCH_STEP) {
      let dot = 0
      let energy = 0

      for (let frame = 0; frame < PITCH_HOP; frame++) {
        const window = WINDOW[frame] ?? 0
        const position = sourcePosition + offset + frame * this.#ratio
        const value = (sampleAt(left, position) + sampleAt(right, position)) * 0.5

        dot += value * window * ((this.#accLeft[frame] ?? 0) + (this.#accRight[frame] ?? 0)) * 0.5
        energy += value * value * window * window
      }

      const score = energy === 0 ? 0 : dot / Math.sqrt(energy * frameEnergy)

      if (score > bestScore) {
        bestScore = score
        best = offset
      }
    }

    return best
  }
}
