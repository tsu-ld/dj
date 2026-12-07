import { RING_FRAMES, RING_MASK } from './resampler.ts'

const FRAME_BYTES = 4

export class SampleRing {
  readonly left = new Float32Array(RING_FRAMES)
  readonly right = new Float32Array(RING_FRAMES)
  write = 0
  #leftover: Buffer<ArrayBufferLike> = Buffer.alloc(0)

  push(chunk: Buffer): void {
    const data = this.#leftover.length === 0 ? chunk : Buffer.concat([this.#leftover, chunk])
    const frames = Math.floor(data.length / FRAME_BYTES)

    for (let frame = 0; frame < frames; frame++) {
      const offset = frame * FRAME_BYTES
      const index = this.write & RING_MASK

      this.left[index] = data.readInt16LE(offset) / 32_768
      this.right[index] = data.readInt16LE(offset + 2) / 32_768
      this.write++
    }

    this.#leftover = data.subarray(frames * FRAME_BYTES)
  }

  pushChunk(chunk: Buffer, after: () => void): void {
    const stride = (RING_FRAMES / 2) * FRAME_BYTES

    for (let offset = 0; offset < chunk.length; offset += stride) {
      this.push(chunk.subarray(offset, offset + stride))
      after()
    }
  }

  pushZeros(frames: number): void {
    for (let frame = 0; frame < frames; frame++) {
      const index = this.write & RING_MASK

      this.left[index] = 0
      this.right[index] = 0
      this.write++
    }
  }
}
