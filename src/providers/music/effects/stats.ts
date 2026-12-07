import type { EffectStreamStats } from './output.ts'

export class StreamStats {
  #processMs = 0
  #maxProcessMs = 0
  #chunks = 0

  record(milliseconds: number): void {
    this.#chunks++
    this.#processMs += milliseconds
    this.#maxProcessMs = Math.max(this.#maxProcessMs, milliseconds)
  }

  snapshot(faulted: boolean): EffectStreamStats {
    return {
      processMs: this.#processMs,
      maxProcessMs: this.#maxProcessMs,
      chunks: this.#chunks,
      faulted,
    }
  }
}
