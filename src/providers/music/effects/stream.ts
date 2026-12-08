import type { EffectMode } from '../../../ports/music.ts'
import { Transform } from 'node:stream'
import { performance } from 'node:perf_hooks'
import type { EffectStreamOptions, ScheduledMode } from './presets.ts'
import { EFFECT_PRESETS } from './presets.ts'
import { interpolateAt, RING_MASK, resampleAt, SAMPLE_RATE } from './resampler.ts'
import { approach, EndFade, PcmOutput } from './output.ts'
import { SampleRing } from './ring.ts'
import { StreamStats } from './stats.ts'
import { BLOCK_FRAMES, SourceClock } from './clock.ts'
import { PITCH_LOOKAHEAD, PitchStage } from './pitch.ts'
import { HallReverb } from './reverb.ts'
import { renderTail } from './tail.ts'
import { CROSSFADE_FRAMES, RATE_STEP, WET_STEP } from './timing.ts'

type Stage = 'dry' | 'toProcessed' | 'processed' | 'toDry'

const STREAM_LOOKAHEAD = PITCH_LOOKAHEAD
const END_FADE_FRAMES = 300

export class EffectStream extends Transform {
  vol = 1
  #stage: Stage
  #mode: EffectMode
  #rate: number
  #targetRate: number
  #wet: number
  #targetWet: number
  #pendingRate: number
  #pendingWet: number
  #mix: number
  #read: number
  #rendered = 0
  #flushEnd = 0
  #fade = new EndFade()
  #pitch: PitchStage
  faulted = false
  #stats = new StreamStats()
  #clock: SourceClock
  #schedule: Array<ScheduledMode>
  readonly #ring = new SampleRing()
  readonly #resampled = new Float32Array(2)
  readonly #reverbed = new Float32Array(2)
  readonly #frame = new Float32Array(2)
  readonly #reverb = new HallReverb()
  readonly #output: PcmOutput

  constructor(options: EffectStreamOptions = {}) {
    super()

    const mode = options.mode ?? 'original'
    const preset = EFFECT_PRESETS[mode]
    const active = mode !== 'original'

    this.#mode = mode
    this.#stage = active ? 'processed' : 'dry'
    this.#rate = active ? preset.rate : 1
    this.#targetRate = this.#rate
    this.#wet = active ? preset.wet : 0
    this.#targetWet = this.#wet
    this.#pendingRate = this.#rate
    this.#pendingWet = this.#wet
    this.#mix = active ? 1 : 0
    this.#read = 0
    this.#clock = new SourceClock(Math.round((options.sourceOffsetSeconds ?? 0) * SAMPLE_RATE))
    this.#pitch = new PitchStage(mode === 'chipmunk', preset.pitch)
    this.#output = new PcmOutput((block) => this.push(block))
    this.#schedule = options.schedule === undefined ? [] : [...options.schedule]
  }

  stats() {
    return this.#stats.snapshot(this.faulted)
  }

  sourceSeconds(): number {
    return this.#clock.sourceSeconds(this.#read)
  }

  heardSeconds(): number {
    return this.#clock.heardSeconds()
  }

  consumedPacket(): void {
    this.#clock.consume()
  }

  setMode(mode: EffectMode): void {
    const next = EFFECT_PRESETS[mode]

    this.#pitch.set(mode === 'chipmunk', next.pitch)
    if (mode === this.#mode) {
      return
    }

    this.#mode = mode

    if (mode === 'original') {
      if (this.#stage === 'processed' || this.#stage === 'toProcessed') {
        this.#stage = 'toDry'
        this.#targetRate = 1
        this.#targetWet = 0
      }

      return
    }

    const preset = next

    if (this.#stage !== 'processed') {
      this.#stage = 'toProcessed'
      this.#pendingRate = preset.rate
      this.#pendingWet = preset.wet
      this.#targetRate = 1
      this.#targetWet = 0

      return
    }

    this.#targetRate = preset.rate
    this.#targetWet = preset.wet
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void {
    const started = performance.now()

    try {
      if (this.faulted) {
        this.push(chunk)
      } else {
        this.#ring.pushChunk(chunk, () => this.#generate(false))
      }
    } catch {
      this.faulted = true
      this.#stage = 'dry'
      this.#rate = 1
      this.#wet = 0
      this.#mix = 0
      this.#read = Math.floor(this.#read)
      this.#reverb.reset()

      while (this.#read < this.#ring.write) {
        this.#nextFrame()
        this.#writeFrame()
      }
    } finally {
      this.#stats.record(performance.now() - started)
      callback()
    }
  }

  override _flush(callback: () => void): void {
    if (!this.faulted) {
      try {
        this.#flushEnd = this.#ring.write
        this.#fade.start(END_FADE_FRAMES)
        this.#ring.pushZeros(STREAM_LOOKAHEAD)
        this.#generate(true)
        this.#fade.stop()
        this.#output.flush()
        renderTail(this.#reverb, this.#wet, this.#frame, () => this.#writeFrame())
        this.#output.flush()
      } catch {
        this.faulted = true
      }
    }

    callback()
  }

  #generate(flush: boolean): void {
    while (this.#canGenerate(flush)) {
      this.#nextFrame()
      this.#writeFrame()
    }
  }

  #canGenerate(flush: boolean): boolean {
    if (this.#stage === 'dry') {
      return this.#read < (flush ? this.#flushEnd : this.#ring.write - STREAM_LOOKAHEAD)
    }

    if (flush) {
      return this.#read < this.#flushEnd
    }

    return this.#read < this.#ring.write - STREAM_LOOKAHEAD
  }

  #nextFrame(): void {
    if (this.#rendered % BLOCK_FRAMES === 0) {
      this.#clock.record(this.sourceSeconds())
    }

    for (;;) {
      const next = this.#schedule[0]

      if (next === undefined || this.#rendered < next.atFrame) {
        break
      }

      this.#schedule.shift()
      this.setMode(next.mode)
    }

    if (this.#stage === 'dry') {
      const index = Math.round(this.#read) & RING_MASK
      const fade =
        this.#flushEnd > 0 && this.#read >= this.#flushEnd - END_FADE_FRAMES ? this.#fade.gain() : 1

      this.#read += 1
      this.#rendered++
      this.#frame[0] = (this.#ring.left[index] ?? 0) * this.vol * fade
      this.#frame[1] = (this.#ring.right[index] ?? 0) * this.vol * fade

      return
    }

    if (this.#stage === 'toProcessed') {
      this.#mix = Math.min(1, this.#mix + 1 / CROSSFADE_FRAMES)

      if (this.#mix >= 1) {
        this.#stage = 'processed'
        this.#targetRate = this.#pendingRate
        this.#targetWet = this.#pendingWet
      }
    } else if (this.#stage === 'toDry') {
      this.#rate = approach(this.#rate, 1, RATE_STEP)
      this.#wet = approach(this.#wet, 0, WET_STEP)

      if (this.#rate === 1 && this.#wet === 0 && this.#pitch.mix === 0) {
        this.#read = Math.round(this.#read)
        this.#mix = Math.max(0, this.#mix - 1 / CROSSFADE_FRAMES)

        if (this.#mix <= 0) {
          this.#stage = 'dry'
          this.#reverb.reset()
          this.#nextFrame()

          return
        }
      }
    }

    if (this.#stage === 'processed') {
      this.#rate = approach(this.#rate, this.#targetRate, RATE_STEP)
      this.#wet = approach(this.#wet, this.#targetWet, WET_STEP)
      this.#mix = Math.min(1, this.#mix + 1 / CROSSFADE_FRAMES)
    }

    interpolateAt(this.#ring.left, this.#ring.right, this.#read, this.#frame)
    resampleAt(this.#ring.left, this.#ring.right, this.#read, this.#resampled)
    this.#pitch.step()
    const pitched = this.#pitch.process(
      this.#ring.left,
      this.#ring.right,
      this.#read,
      this.#resampled,
    )
    this.#read += this.#rate
    this.#rendered++
    if (this.#wet > 0 || this.#targetWet > 0) {
      this.#reverb.process(pitched[0] ?? 0, pitched[1] ?? 0, this.#wet, this.#reverbed)
    } else {
      this.#reverbed[0] = 0
      this.#reverbed[1] = 0
    }

    const fade =
      this.#flushEnd > 0 && this.#read >= this.#flushEnd - END_FADE_FRAMES ? this.#fade.gain() : 1
    const dryGain = 1 - 0.22 * Math.min(1, this.#wet / EFFECT_PRESETS.slowed.wet)
    const left = ((pitched[0] ?? 0) * dryGain * fade + (this.#reverbed[0] ?? 0)) * this.vol
    const right = ((pitched[1] ?? 0) * dryGain * fade + (this.#reverbed[1] ?? 0)) * this.vol

    if (this.#mix >= 1) {
      this.#frame[0] = left
      this.#frame[1] = right

      return
    }

    this.#frame[0] = (this.#frame[0] ?? 0) * (1 - this.#mix) + left * this.#mix
    this.#frame[1] = (this.#frame[1] ?? 0) * (1 - this.#mix) + right * this.#mix
  }

  #writeFrame(): void {
    this.#output.write(this.#frame[0] ?? 0, this.#frame[1] ?? 0, true)
  }
}
