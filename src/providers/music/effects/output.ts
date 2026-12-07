const FRAME_BYTES = 4
const BLOCK_FRAMES = 960

export class PcmOutput {
  readonly #push: (block: Buffer) => void
  #buffer = Buffer.allocUnsafe(BLOCK_FRAMES * FRAME_BYTES)
  #offset = 0

  constructor(push: (block: Buffer) => void) {
    this.#push = push
  }

  write(left: number, right: number, soft: boolean, gain = 1): void {
    const playedLeft = soft ? softClip(left) : left
    const playedRight = soft ? softClip(right) : right

    this.#buffer.writeInt16LE(Math.round(playedLeft * gain * 32_767), this.#offset)
    this.#buffer.writeInt16LE(Math.round(playedRight * gain * 32_767), this.#offset + 2)
    this.#offset += FRAME_BYTES

    if (this.#offset === this.#buffer.length) {
      this.flush()
    }
  }

  flush(): void {
    if (this.#offset === 0) {
      return
    }

    this.#push(Buffer.from(this.#buffer.subarray(0, this.#offset)))
    this.#offset = 0
  }
}

export class EndFade {
  #active = false
  #total = 1
  #left = 0

  start(total: number): void {
    this.#active = true
    this.#total = Math.max(1, total)
    this.#left = this.#total - 1
  }

  stop(): void {
    this.#active = false
  }

  gain(): number {
    if (!this.#active) {
      return 1
    }

    const gain = this.#left / this.#total

    this.#left = Math.max(0, this.#left - 1)

    return gain
  }
}

export interface EffectStreamStats {
  readonly processMs: number
  readonly maxProcessMs: number
  readonly chunks: number
  readonly faulted: boolean
}

export function approach(value: number, target: number, step: number): number {
  if (value === target) {
    return value
  }

  return value < target ? Math.min(target, value + step) : Math.max(target, value - step)
}

function softClip(value: number): number {
  if (value > 0.95) {
    return 0.95 + 0.05 * Math.tanh((value - 0.95) / 0.05)
  }

  if (value < -0.95) {
    return -0.95 - 0.05 * Math.tanh((-value - 0.95) / 0.05)
  }

  return value
}
