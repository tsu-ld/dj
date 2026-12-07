export const BLOCK_FRAMES = 960

import { SAMPLE_RATE } from './resampler.ts'

const HISTORY = 4096

export class SourceClock {
  #starts: Array<number> = []
  #index = 0
  readonly #offsetFrames: number
  #heard: number

  constructor(offsetFrames: number) {
    this.#offsetFrames = offsetFrames
    this.#heard = offsetFrames / SAMPLE_RATE
  }

  sourceSeconds(readFrames: number): number {
    return (this.#offsetFrames + readFrames) / SAMPLE_RATE
  }

  record(seconds: number): void {
    this.#starts.push(seconds)

    if (this.#starts.length > HISTORY) {
      this.#starts.shift()
      this.#index = Math.max(0, this.#index - 1)
    }
  }

  consume(): void {
    const next = this.#starts[this.#index]

    if (next !== undefined) {
      this.#heard = next
      this.#index++
    }

    if (this.#index > 512) {
      this.#starts.splice(0, this.#index)
      this.#index = 0
    }
  }

  heardSeconds(): number {
    return this.#heard
  }
}
