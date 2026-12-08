import { SAMPLE_RATE } from './resampler.ts'

const COMB_TUNINGS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617, 1687, 1749, 1811, 1873]
const ALLPASS_TUNINGS = [556, 441, 341, 225]
const STEREO_SPREAD = 25
const INPUT_GAIN = 0.015
const FEEDBACK = 0.93
const DAMPING = 0.2
const ALLPASS_FEEDBACK = 0.5
const HIGH_PASS = 0.9767
const LOW_PASS = 0.399
const PRE_DELAY_SECONDS = 0.025

interface Comb {
  readonly buffer: Float32Array
  index: number
  store: number
}

interface Allpass {
  readonly buffer: Float32Array
  index: number
}

export class HallReverb {
  readonly #combLeft: Array<Comb>
  readonly #combRight: Array<Comb>
  readonly #allpassLeft: Array<Allpass>
  readonly #allpassRight: Array<Allpass>
  readonly #preLeft: Float32Array
  readonly #preRight: Float32Array
  #preIndex = 0
  #highLeft = 0
  #highRight = 0
  #lowLeft = 0
  #lowRight = 0
  #previousLeft = 0
  #previousRight = 0

  constructor() {
    const scale = SAMPLE_RATE / 44_100

    this.#combLeft = COMB_TUNINGS.map((tuning) => comb(tuning * scale))
    this.#combRight = COMB_TUNINGS.map((tuning) => comb((tuning + STEREO_SPREAD) * scale))
    this.#allpassLeft = ALLPASS_TUNINGS.map((tuning) => allpass(tuning * scale))
    this.#allpassRight = ALLPASS_TUNINGS.map((tuning) => allpass((tuning + STEREO_SPREAD) * scale))
    this.#preLeft = new Float32Array(Math.round(PRE_DELAY_SECONDS * SAMPLE_RATE))
    this.#preRight = new Float32Array(Math.round(PRE_DELAY_SECONDS * SAMPLE_RATE))
  }

  reset(): void {
    for (const comb of [...this.#combLeft, ...this.#combRight]) {
      comb.buffer.fill(0)
      comb.index = 0
      comb.store = 0
    }

    for (const allpass of [...this.#allpassLeft, ...this.#allpassRight]) {
      allpass.buffer.fill(0)
      allpass.index = 0
    }

    this.#preLeft.fill(0)
    this.#preRight.fill(0)
    this.#preIndex = 0
    this.#highLeft = 0
    this.#highRight = 0
    this.#lowLeft = 0
    this.#lowRight = 0
    this.#previousLeft = 0
    this.#previousRight = 0
  }

  process(left: number, right: number, wet: number, out: Float32Array): void {
    const delayedLeft = this.#preLeft[this.#preIndex] ?? 0
    const delayedRight = this.#preRight[this.#preIndex] ?? 0

    this.#preLeft[this.#preIndex] = left
    this.#preRight[this.#preIndex] = right
    this.#preIndex = (this.#preIndex + 1) % this.#preLeft.length

    this.#lowLeft = delayedLeft * (1 - LOW_PASS) + this.#lowLeft * LOW_PASS
    this.#lowRight = delayedRight * (1 - LOW_PASS) + this.#lowRight * LOW_PASS

    const inputLeft = this.#lowLeft * INPUT_GAIN
    const inputRight = this.#lowRight * INPUT_GAIN
    let reverbLeft = 0
    let reverbRight = 0

    for (const [index, leftComb] of this.#combLeft.entries()) {
      const rightComb = this.#combRight[index]

      if (rightComb === undefined) {
        continue
      }

      const leftSample = leftComb.buffer[leftComb.index] ?? 0

      leftComb.store = leftSample * (1 - DAMPING) + leftComb.store * DAMPING
      leftComb.buffer[leftComb.index] = inputLeft + leftComb.store * FEEDBACK
      leftComb.index = (leftComb.index + 1) % leftComb.buffer.length
      reverbLeft += leftSample

      const rightSample = rightComb.buffer[rightComb.index] ?? 0

      rightComb.store = rightSample * (1 - DAMPING) + rightComb.store * DAMPING
      rightComb.buffer[rightComb.index] = inputRight + rightComb.store * FEEDBACK
      rightComb.index = (rightComb.index + 1) % rightComb.buffer.length
      reverbRight += rightSample
    }

    for (const [index, leftAllpass] of this.#allpassLeft.entries()) {
      const rightAllpass = this.#allpassRight[index]

      if (rightAllpass === undefined) {
        continue
      }

      const leftSample = leftAllpass.buffer[leftAllpass.index] ?? 0

      leftAllpass.buffer[leftAllpass.index] = reverbLeft + leftSample * ALLPASS_FEEDBACK
      reverbLeft = leftSample - reverbLeft
      leftAllpass.index = (leftAllpass.index + 1) % leftAllpass.buffer.length

      const rightSample = rightAllpass.buffer[rightAllpass.index] ?? 0

      rightAllpass.buffer[rightAllpass.index] = reverbRight + rightSample * ALLPASS_FEEDBACK
      reverbRight = rightSample - reverbRight
      rightAllpass.index = (rightAllpass.index + 1) % rightAllpass.buffer.length
    }

    this.#highLeft = HIGH_PASS * (this.#highLeft + reverbLeft - this.#previousLeft)
    this.#highRight = HIGH_PASS * (this.#highRight + reverbRight - this.#previousRight)
    this.#previousLeft = reverbLeft
    this.#previousRight = reverbRight

    out[0] = this.#highLeft * wet
    out[1] = this.#highRight * wet
  }
}

function comb(length: number): Comb {
  return { buffer: new Float32Array(Math.round(length)), index: 0, store: 0 }
}

function allpass(length: number): Allpass {
  return { buffer: new Float32Array(Math.round(length)), index: 0 }
}
