import type { Client } from 'discord.js'
import type { Queue, Song } from 'distube'
import type { AppConfig } from '../../config.ts'
import type { Clock } from '../../core/clock.ts'
import type { Logger } from '../../core/logger.ts'
import type { BeforeStreamInput, MusicPort, QueueView } from '../../ports/music.ts'
import { createAudioPlayer, createAudioResource } from '@discordjs/voice'
import { SpotifyPlugin } from '@distube/spotify'
import { DisTube } from 'distube'
import { keyedQueue } from '../../core/async.ts'
import { errorMessage } from '../../core/errors.ts'
import { audioHealth } from './audio-health.ts'
import { audioOverMusic } from './audio-over-music.ts'
import { audioCache } from './cache.ts'
import { MusicCatalog } from './catalog.ts'
import { musicControls } from './controls.ts'
import { createEmitter } from './emitter.ts'
import { musicEvents } from './events.ts'
import { extractor } from './extraction.ts'
import { effectController } from './effects/controller.ts'
import { effectPlayback } from './effects/voice.ts'
import { MetadataCatalog } from './metadata.ts'
import { framePacing } from './pacing.ts'
import { musicPlay } from './play.ts'
import { currentForStream, queueView } from './queue.ts'
import { streamResolver } from './stream.ts'

const AUDIO_STREAM_OF_THE_DOWNLOADED_VIDEO = '0:a'

interface MusicEngineDeps {
  client: Client
  config: AppConfig['music']
  logger: Logger
  clock: Clock
  beforeStream: (input: BeforeStreamInput) => Promise<void>
}

export function musicEngine(deps: MusicEngineDeps): MusicPort {
  const logger = deps.logger.child({ module: 'music' })
  const extraction = extractor({ command: deps.config.extractorCommand, logger })
  const cache = audioCache({
    dir: deps.config.cacheDir,
    maxBytes: deps.config.cacheMaxBytes,
    maxAgeMs: deps.config.cacheMaxAgeMs,
    extraction,
    logger,
  })

  const stream = streamResolver({
    cache,
    extraction,
    clock: deps.clock,
    logger,
    beforeStream: beforeStreamFor,
  })
  const catalog = new MusicCatalog({ extraction, stream, logger })

  const player = new DisTube(deps.client, {
    plugins: [metadataPlugin(), catalog],
    emitAddListWhenCreatingQueue: true,
    emitAddSongWhenCreatingQueue: false,
    savePreviousSongs: false,
    ffmpeg: {
      args: {
        output: { map: AUDIO_STREAM_OF_THE_DOWNLOADED_VIDEO },
      },
    },
  })

  const mutations = keyedQueue()
  const { emitter, clear: clearEvents } = createEmitter()
  const pacing = framePacing({ logger })
  const health = audioHealth({ clock: deps.clock, logger })
  const effects = effectController()
  const playback = effectPlayback({ player, effects, pacing, logger })
  let disposed = false

  const audio = audioOverMusic({
    access: {
      voice(guildId) {
        return player.voices.get(guildId) ?? null
      },
      queue(guildId) {
        return player.getQueue(guildId) ?? null
      },
      async join(channel) {
        return player.voices.join(channel)
      },
    },
    logger,
    welcomeFile: deps.config.welcomeFile,
    createPlayer: createAudioPlayer,
    createResource: createAudioResource,
    pace: pacing.patch,
  })

  function metadataPlugin(): MetadataCatalog {
    const source = deps.config.metadata.enabled
      ? new SpotifyPlugin({
          api: {
            clientId: deps.config.metadata.clientId,
            clientSecret: deps.config.metadata.clientSecret,
          },
        })
      : new SpotifyPlugin()

    return new MetadataCatalog({ source, logger })
  }

  function viewOf(queue: Queue): QueueView {
    return queueView(queue, (song) => catalog.trackOf(song), effects.modeOf(queue.id))
  }

  function leave(guildId: string): void {
    player.voices.get(guildId)?.leave()
  }

  function queueForSong(song: Song): Queue | null {
    const guildId = song.member?.guild?.id

    if (guildId !== undefined) {
      return player.getQueue(guildId) ?? null
    }

    for (const queue of player.queues.collection.values()) {
      if (queue.songs[0] === song) {
        return queue
      }
    }

    return null
  }

  async function beforeStreamFor(song: Song): Promise<void> {
    const queue = queueForSong(song)

    if (!queue || !currentForStream(song, queue)) {
      return
    }

    await deps.beforeStream({ guildId: queue.id, view: viewOf(queue) })
  }

  const events = musicEvents({
    player,
    client: deps.client,
    catalog,
    cache,
    emitter,
    forgetStream: (songId) => stream.forget(songId),
    leave,
    viewOf,
    health,
    pacing: () => pacing.stats(),
    effectStats: (guildId) => effects.stats(guildId),
    logger,
  })

  const play = musicPlay({ player, catalog, audio, mutations, logger })
  events.detach.push(
    emitter.on('queueCleared', ({ guildId }) => effects.clear(guildId)),
    emitter.on('queueEnded', ({ guildId }) => effects.clear(guildId)),
    emitter.on('disconnected', ({ guildId }) => effects.clear(guildId)),
  )

  const controls = musicControls({
    player,
    catalog,
    mutations,
    emitter,
    effects,
    viewOf,
    leave,
    streamReplaced: events.watchStream,
  })

  return {
    play,
    ...controls,
    effect: (guildId) => effects.modeOf(guildId),
    audio,
    on: emitter.on,
    async dispose() {
      if (disposed) {
        return
      }

      disposed = true

      playback.dispose()

      for (const off of events.detach) {
        off()
      }

      health.dispose()
      await audio.dispose()

      const queuesAtShutdown = [...player.queues.collection.values()]

      for (const queue of queuesAtShutdown) {
        await queue.stop().catch((error: unknown) => {
          logger.warn('music.stop_failed', { guildId: queue.id, error: errorMessage(error) })
        })
      }

      const voicesAtShutdown = [...player.voices.collection.values()]

      for (const voice of voicesAtShutdown) {
        voice.leave()
      }

      effects.dispose()
      clearEvents()
      stream.dispose()
      cache.dispose()
      await extraction.dispose()
    },
  }
}
