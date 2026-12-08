export const SAMPLE_RATE = 48_000
export const RING_FRAMES = 1 << 16
export const RING_MASK = RING_FRAMES - 1

const TAPS = 48
const HALF = TAPS / 2
const PHASES = 1024
const CUTOFF = 0.385

export const LOOKAHEAD = HALF + 1

const TABLE = buildTable()

function buildTable(): Float32Array {
  const table = new Float32Array(PHASES * TAPS)

  for (let phase = 0; phase < PHASES; phase++) {
    const fraction = phase / PHASES
    let total = 0

    for (let tap = 0; tap < TAPS; tap++) {
      const distance = fraction - (tap - HALF + 1)
      const sinc =
        distance === 0
          ? 2 * CUTOFF
          : Math.sin(2 * Math.PI * CUTOFF * distance) / (Math.PI * distance)
      const window =
        0.42 -
        0.5 * Math.cos((2 * Math.PI * (tap + 0.5)) / TAPS) +
        0.08 * Math.cos((4 * Math.PI * (tap + 0.5)) / TAPS)
      const value = sinc * window

      table[phase * TAPS + tap] = value
      total += value
    }

    for (let tap = 0; tap < TAPS; tap++) {
      table[phase * TAPS + tap] = (table[phase * TAPS + tap] ?? 0) / total
    }
  }

  return table
}

export function resampleAt(
  left: Float32Array,
  right: Float32Array,
  position: number,
  out: Float32Array,
): void {
  const whole = Math.floor(position)
  const fraction = position - whole
  const phase = Math.min(PHASES - 1, Math.round(fraction * PHASES))
  const base = phase * TAPS
  let sampleLeft = 0
  let sampleRight = 0

  for (let tap = 0; tap < TAPS; tap++) {
    const index = (whole + tap - HALF + 1) & RING_MASK
    const weight = TABLE[base + tap] ?? 0

    sampleLeft += (left[index] ?? 0) * weight
    sampleRight += (right[index] ?? 0) * weight
  }

  out[0] = sampleLeft
  out[1] = sampleRight
}

export function interpolateAt(
  left: Float32Array,
  right: Float32Array,
  position: number,
  out: Float32Array,
): void {
  const whole = Math.floor(position)
  const fraction = position - whole
  const before = (whole - 1) & RING_MASK
  const at = whole & RING_MASK
  const after = (whole + 1) & RING_MASK
  const beyond = (whole + 2) & RING_MASK

  out[0] = cubic(left[before] ?? 0, left[at] ?? 0, left[after] ?? 0, left[beyond] ?? 0, fraction)
  out[1] = cubic(
    right[before] ?? 0,
    right[at] ?? 0,
    right[after] ?? 0,
    right[beyond] ?? 0,
    fraction,
  )
}

function cubic(first: number, second: number, third: number, fourth: number, t: number): number {
  const a = 0.5 * (third - first)
  const b = first - 2.5 * second + 2 * third - 0.5 * fourth
  const c = -0.5 * first + 1.5 * second - 1.5 * third + 0.5 * fourth

  return ((c * t + b) * t + a) * t + second
}
