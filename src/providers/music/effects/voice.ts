import type { DisTube, DisTubeStream, DisTubeVoice, Queue } from 'distube'
import type { Logger } from '../../../core/logger.ts'
import type { FramePacing } from '../pacing.ts'
import type { EffectController } from './controller.ts'
import { createAudioResource, StreamType } from '@discordjs/voice'
import { Events } from 'distube'

export interface EffectPlayback {
  dispose: () => void
}

export function effectPlayback(deps: {
  player: DisTube
  effects: EffectController
  pacing: FramePacing
  logger: Logger
}): EffectPlayback {
  const { player, effects, pacing, logger } = deps
  const installed = new WeakSet<DisTubeVoice>()
  let disposed = false

  function install(queue: Queue): void {
    if (disposed || installed.has(queue.voice)) {
      return
    }

    installed.add(queue.voice)

    try {
      pacing.patch(queue.voice.audioPlayer)
      wrap(queue.voice)
    } catch (error) {
      logger.error('music.effect_install_failed', error, { guildId: queue.id })
    }
  }

  function wrap(voice: DisTubeVoice): void {
    const target = voice as DisTubeVoice & {
      play: (stream: DisTubeStream) => Promise<void>
    }
    const play = target.play.bind(target)

    target.play = async (stream) => {
      try {
        const queue = player.getQueue(voice.id)
        const song = queue?.songs[0] ?? null
        const effectsStream = effects.begin(voice.id, song, stream.seekTime)

        const resource = createAudioResource(effectsStream, { inputType: StreamType.Raw })
        const read = resource.read.bind(resource)

        resource.read = () => {
          const packet = read()

          if (packet !== null) {
            effectsStream.consumedPacket()
          }

          return packet
        }
        Object.assign(stream, { stream: effectsStream, audioResource: resource })
        effectsStream.once('close', () => stream.kill())
      } catch (error) {
        effects.fail(voice.id)
        logger.error('music.effect_attach_failed', error, { guildId: voice.id })
      }

      await play(stream)
    }
  }

  function onQueue(queue: Queue): void {
    install(queue)
  }

  player.on(Events.INIT_QUEUE, onQueue)

  return {
    dispose() {
      disposed = true
      player.off(Events.INIT_QUEUE, onQueue)
    },
  }
}
