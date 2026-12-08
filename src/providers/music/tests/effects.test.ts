import type { EffectMode } from '../../../ports/music.ts'
import { Readable } from 'node:stream'
import { describe, expect, test } from 'bun:test'
import { effectController } from '../effects/controller.ts'
import { EffectStream } from '../effects/stream.ts'

const RATE = 48_000
const FRAME_BYTES = 4

function pcm(seconds: number, frequency = 440, amplitude = 0.5): Buffer {
  const frames = Math.round(seconds * RATE)
  const buffer = Buffer.allocUnsafe(frames * FRAME_BYTES)

  for (let frame = 0; frame < frames; frame++) {
    const value = Math.round(
      Math.sin((2 * Math.PI * frequency * frame) / RATE) * amplitude * 32_767,
    )

    buffer.writeInt16LE(value, frame * FRAME_BYTES)
    buffer.writeInt16LE(value, frame * FRAME_BYTES + 2)
  }

  return buffer
}

async function render(
  input: Buffer,
  mode: EffectMode = 'original',
  schedule?: ReadonlyArray<{ atFrame: number; mode: EffectMode }>,
): Promise<{ output: Buffer; stream: EffectStream }> {
  const stream = new EffectStream(schedule === undefined ? { mode } : { mode, schedule })
  const chunks: Array<Buffer> = []

  for await (const chunk of Readable.from([input]).pipe(stream)) {
    chunks.push(chunk as Buffer)
  }

  return { output: Buffer.concat(chunks), stream }
}

function energy(buffer: Buffer, frequency: number): number {
  let first: number
  let second = 0
  let third = 0
  const coefficient = 2 * Math.cos((2 * Math.PI * frequency) / RATE)
  const frames = Math.floor(buffer.length / FRAME_BYTES)

  for (let frame = 0; frame < frames; frame++) {
    const sample = buffer.readInt16LE(frame * FRAME_BYTES) / 32_768

    first = sample + coefficient * second - third
    third = second
    second = first
  }

  return Math.sqrt(second * second + third * third - coefficient * second * third) / frames
}

function peak(buffer: Buffer): number {
  let highest = 0

  for (let offset = 0; offset < buffer.length; offset += 2) {
    highest = Math.max(highest, Math.abs(buffer.readInt16LE(offset)))
  }

  return highest / 32_767
}

describe('EffectStream', () => {
  test('original passes the samples through unchanged', async () => {
    const input = pcm(0.3)
    const { output, stream } = await render(input)

    expect(
      output
        .subarray(0, input.length - 300 * FRAME_BYTES)
        .equals(input.subarray(0, input.length - 300 * FRAME_BYTES)),
    ).toBe(true)
    expect(stream.faulted).toBe(false)
    expect(stream.sourceSeconds()).toBeCloseTo(0.3, 2)
  })

  test('the end of the stream is faded instead of cut', async () => {
    const { output } = await render(pcm(0.25, 440, 0.95))
    const frames = Math.floor(output.length / FRAME_BYTES)
    const peakBetween = (from: number, to: number): number => {
      let highest = 0

      for (let frame = from; frame < to; frame++) {
        highest = Math.max(highest, Math.abs(output.readInt16LE(frame * FRAME_BYTES)))
      }

      return highest / 32_767
    }
    const before = peakBetween(frames - 480, frames - 240)
    const last = peakBetween(frames - 240, frames)

    expect(last).toBeLessThan(before)
  })

  test('the heard clock advances only when a packet is consumed', async () => {
    const { stream } = await render(pcm(1), 'original')

    expect(stream.heardSeconds()).toBe(0)

    for (let packet = 0; packet < 10; packet++) {
      stream.consumedPacket()
    }

    expect(stream.heardSeconds()).toBeGreaterThan(0.15)
    expect(stream.heardSeconds()).toBeLessThan(0.25)
  })

  test('chipmunk raises pitch without making the song longer', async () => {
    const { output, stream } = await render(pcm(1, 440, 0.5), 'chipmunk')
    const seconds = output.length / (RATE * FRAME_BYTES)

    expect(seconds).toBeCloseTo(1, 1)
    expect(stream.sourceSeconds()).toBeCloseTo(1, 1)
    expect(energy(output, 660)).toBeGreaterThan(energy(output, 440) * 4)
    expect(peak(output)).toBeLessThanOrEqual(1)
  })

  test('nightcore consumes source faster than it plays', async () => {
    const { output, stream } = await render(pcm(1), 'nightcore')
    const seconds = output.length / (RATE * FRAME_BYTES)

    expect(seconds).toBeGreaterThan(0.7)
    expect(seconds).toBeLessThan(0.9)
    expect(stream.sourceSeconds()).toBeCloseTo(1, 1)
    expect(peak(output)).toBeLessThanOrEqual(1)
  })

  test('slowed adds a tail without clipping', async () => {
    const { output, stream } = await render(pcm(1, 220, 0.9), 'slowed')
    const seconds = output.length / (RATE * FRAME_BYTES)

    expect(seconds).toBeGreaterThan(1.1)
    expect(seconds).toBeLessThan(3.4)
    expect(stream.sourceSeconds()).toBeCloseTo(1, 1)
    expect(peak(output)).toBeLessThanOrEqual(1)
  })

  test('switching repeatedly keeps a finite signal and one source position', async () => {
    const { output, stream } = await render(pcm(2, 220, 0.8), 'original', [
      { atFrame: RATE / 2, mode: 'nightcore' },
      { atFrame: RATE, mode: 'slowed' },
      { atFrame: (RATE * 3) / 2, mode: 'original' },
    ])

    expect(stream.faulted).toBe(false)
    expect(stream.sourceSeconds()).toBeCloseTo(2, 1)
    expect(peak(output)).toBeLessThanOrEqual(1)

    for (let offset = 0; offset < output.length; offset += 2) {
      expect(Number.isFinite(output.readInt16LE(offset))).toBe(true)
    }
  })

  test('the controller keeps the sound across songs and resets when cleared', () => {
    const effects = effectController()
    const song = { id: 'a' }
    const first = effects.begin('g1', song, 0)

    effects.setMode('g1', 'nightcore')

    expect(effects.modeOf('g1')).toBe('nightcore')
    expect(effects.sourceSeconds('g1')).toBe(0)

    effects.begin('g1', song, 30)
    expect(effects.modeOf('g1')).toBe('nightcore')
    expect(effects.sourceSeconds('g1')).toBe(30)

    effects.begin('g1', { id: 'b' }, 0)
    expect(effects.modeOf('g1')).toBe('nightcore')

    effects.setMode('g1', 'chipmunk')
    effects.begin('g1', { id: 'b' }, 0)
    expect(effects.modeOf('g1')).toBe('chipmunk')

    effects.clear('g1')
    expect(effects.modeOf('g1')).toBe('original')

    effects.fail('g1')
    expect(effects.modeOf('g1')).toBe('original')
    expect(effects.sourceSeconds('g1')).toBeNull()

    effects.clear('g1')
    expect(effects.streamOf('g1')).toBeNull()
    expect(first.faulted).toBe(false)
  })
})
