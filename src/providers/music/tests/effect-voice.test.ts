import type { DisTube } from 'distube'
import { PassThrough } from 'node:stream'
import { expect, test } from 'bun:test'
import { captureLog } from '../../../tests/fixtures.ts'
import { effectController } from '../effects/controller.ts'
import { EffectStream } from '../effects/stream.ts'
import { effectPlayback } from '../effects/voice.ts'
import { framePacing } from '../pacing.ts'

interface FakeVoice {
  readonly id: string
  readonly audioPlayer: { _stepPrepare: () => void; _state: { missedFrames: number } }
  play: (stream: unknown) => Promise<void>
}

interface FakeQueue {
  readonly id: string
  readonly songs: ReadonlyArray<{ readonly id: string }>
  readonly voice: FakeVoice
}

interface FakePlayer {
  readonly getQueue: () => FakeQueue
  readonly on: (event: string, listener: (queue: unknown) => void) => void
  readonly off: () => void
}

interface Harness {
  readonly queue: FakeQueue
  readonly player: FakePlayer
  readonly listeners: Map<string, (queue: unknown) => void>
  readonly log: ReturnType<typeof captureLog>
}

function harness(play: (stream: unknown) => Promise<void>): Harness {
  const log = captureLog()
  const listeners = new Map<string, (queue: unknown) => void>()
  const voice: FakeVoice = {
    id: 'g1',
    audioPlayer: { _stepPrepare: () => {}, _state: { missedFrames: 0 } },
    play,
  }
  const queue: FakeQueue = { id: 'g1', songs: [{ id: 'song-a' }], voice }
  const player = {
    getQueue: () => queue,
    on(event: string, listener: (queue: unknown) => void) {
      listeners.set(event, listener)
    },
    off() {},
  }

  return { queue, player, listeners, log }
}

test('the voice wrapper replaces the DisTube stream and resource before play', async () => {
  const calls: Array<unknown> = []
  const { queue, player, listeners, log } = harness(async (stream) => {
    calls.push(stream)
  })
  const effects = effectController()
  const pacing = framePacing({ logger: log.logger })
  const playback = effectPlayback({
    player: player as unknown as DisTube,
    effects,
    pacing,
    logger: log.logger,
  })

  listeners.get('initQueue')?.(queue)

  const originalStream = new PassThrough()
  const oldResource = {}
  let killed = false
  const dtStream = {
    seekTime: 0,
    stream: originalStream,
    audioResource: oldResource,
    kill() {
      killed = true
    },
  }

  await queue.voice.play(dtStream)

  expect(calls).toEqual([dtStream])
  expect(dtStream.stream).toBeInstanceOf(EffectStream)
  expect(dtStream.audioResource).not.toBe(oldResource)
  expect(effects.modeOf('g1')).toBe('original')
  expect(effects.streamOf('g1')).toBeInstanceOf(EffectStream)

  playback.dispose()
  effects.dispose()
  await new Promise<void>((resolve) => {
    setImmediate(resolve)
  })

  expect(killed).toBe(true)
})

test('a failed attach leaves the original stream for DisTube and marks the effect unavailable', async () => {
  const { queue, player, listeners, log } = harness(async () => {})
  const effects = effectController()
  const pacing = framePacing({ logger: log.logger })
  const playback = effectPlayback({
    player: player as unknown as DisTube,
    effects,
    pacing,
    logger: log.logger,
  })

  listeners.get('initQueue')?.(queue)

  const originalStream = new PassThrough()
  const dtStream = { seekTime: 0, stream: originalStream, audioResource: {} }

  Object.defineProperty(dtStream, 'stream', {
    set() {
      throw new Error('cannot replace')
    },
    get: () => originalStream,
  })

  await queue.voice.play(dtStream)

  expect(dtStream.stream).toBe(originalStream)
  expect(effects.modeOf('g1')).toBe('original')
  expect(effects.streamOf('g1')).toBeNull()
  expect(log.events).toContain('music.effect_attach_failed')

  playback.dispose()
  effects.dispose()
})
