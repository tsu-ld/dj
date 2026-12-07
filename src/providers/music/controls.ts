import type { DisTube, Queue } from 'distube'
import type { KeyedQueue } from '../../core/async.ts'
import type {
  EffectMode,
  Listener,
  MusicPort,
  PlaybackStatus,
  QueueView,
} from '../../ports/music.ts'
import type { MusicCatalog } from './catalog.ts'
import type { EffectController } from './effects/controller.ts'
import type { MusicEmitter } from './emitter.ts'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AudioPlayerStatus } from '@discordjs/voice'
import { UserError } from '../../core/errors.ts'
import { MESSAGES } from '../../messages.ts'
import { addressOf, removeSongAt, skipSong } from './queue.ts'

type Controls = Pick<
  MusicPort,
  | 'pause'
  | 'resume'
  | 'toggle'
  | 'skip'
  | 'stop'
  | 'shuffle'
  | 'remove'
  | 'radio'
  | 'setEffect'
  | 'seek'
  | 'view'
  | 'status'
>

function reopenable(url: string | undefined): boolean {
  if (url === undefined) {
    return false
  }

  return !url.startsWith('file://') || existsSync(fileURLToPath(url))
}

export function musicControls(deps: {
  player: DisTube
  catalog: MusicCatalog
  mutations: KeyedQueue
  emitter: MusicEmitter
  effects: EffectController
  viewOf: (queue: Queue) => QueueView
  leave: (guildId: string) => void
  streamReplaced: (queue: Queue) => void
}): Controls {
  const { player, catalog, mutations, emitter, effects, viewOf, leave, streamReplaced } = deps

  function requireQueue(guildId: string): Queue {
    const queue = player.getQueue(guildId)

    if (!queue) {
      throw new UserError(MESSAGES.nothingPlaying)
    }

    return queue
  }

  function emitState(queue: Queue): void {
    emitter.emit('stateChanged', { ...addressOf(queue), view: viewOf(queue) })
  }

  function status(guildId: string): PlaybackStatus | null {
    const voice = player.voices.get(guildId)

    if (!voice) {
      return null
    }

    const status = voice.audioPlayer.state.status
    const playing = status === AudioPlayerStatus.Playing
    const paused = status === AudioPlayerStatus.Paused || status === AudioPlayerStatus.AutoPaused
    // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/core/DisTubeVoice.ts#L219): playbackTime adds the stream's seek offset before any audio played, and stop() keeps the last stream, so an idle player still reports it; only an on-air player is read.
    const onAir = playing || paused || status === AudioPlayerStatus.Buffering
    const effectSeconds = onAir ? effects.sourceSeconds(guildId) : null

    return {
      state: playing ? 'playing' : paused ? 'paused' : 'idle',
      playbackDurationMs:
        effectSeconds === null
          ? onAir
            ? Math.round(voice.playbackTime * 1000)
            : 0
          : Math.max(0, Math.round(effectSeconds * 1000)),
    }
  }

  // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/core/DisTubeVoice.ts#L188-L189): a seek while paused leaves the new stream unplayed until resume and keeps the previous one as pausingStream, and one while buffering rebuilds the stream; a seek needs a playing player.
  function seekableLength(guildId: string, queue: Queue, songId: string): number {
    const song = queue.songs[0]

    if (!song || song.id !== songId) {
      throw new UserError(MESSAGES.seekStale)
    }

    const played = song.stream.playFromSource ? song : song.stream.song
    const length = Math.min(song.duration, played?.duration ?? 0)
    const url = played?.stream.playFromSource ? played.stream.url : undefined

    if (song.isLive || !(length > 0) || status(guildId)?.state !== 'playing' || !reopenable(url)) {
      throw new UserError(MESSAGES.seekUnavailable)
    }

    return length
  }

  async function skipCurrent(queue: Queue, by: Listener): Promise<void> {
    const current = queue.songs[0]

    if (current) {
      emitter.emit('trackSkipped', { guildId: queue.id, track: catalog.trackOf(current), by })
    }

    await skipSong(queue, async () => clear(queue, false))
  }

  async function clear(queue: Queue, resetStation: boolean): Promise<void> {
    // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/struct/Queue.ts#L433): queue.stop() emits neither FINISH nor DISCONNECT and does not leave voice; the bot leaves and tells the emitter.
    await queue.stop()
    leave(queue.id)
    emitter.emit('queueCleared', { guildId: queue.id, resetStation })
  }

  return {
    async pause(guildId) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        if (!queue.paused) {
          await queue.pause()
        }

        emitState(queue)
      })
    },
    async resume(guildId) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        if (queue.paused) {
          await queue.resume()
        }

        emitState(queue)
      })
    },
    async toggle(guildId) {
      return mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        await (queue.paused ? queue.resume() : queue.pause())
        emitState(queue)

        return queue.paused
      })
    },
    async skip(guildId, by) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        await skipCurrent(queue, by)
      })
    },
    async stop(guildId, options) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        await clear(queue, options?.resetStation === true)
      })
    },
    async shuffle(guildId) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        await queue.shuffle()
        emitState(queue)
      })
    },
    async remove(guildId, position, by) {
      return mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        const song = queue.songs[position - 1]

        if (!song) {
          throw new UserError(MESSAGES.removeOutOfRange)
        }

        const removed = catalog.trackOf(song).title

        await removeSongAt(queue, position, async () => skipCurrent(queue, by))

        if (player.getQueue(guildId) === queue) {
          emitState(queue)
        }

        return removed
      })
    },
    async radio(guildId) {
      return mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        queue.toggleAutoplay()

        emitState(queue)

        return queue.autoplay
      })
    },
    async setEffect(guildId, mode: EffectMode, songId?: string) {
      return mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)

        if (songId !== undefined && queue.songs[0]?.id !== songId) {
          throw new UserError(MESSAGES.effectStale)
        }

        const stream = effects.streamOf(guildId)

        if (stream === null || stream.faulted) {
          throw new UserError(MESSAGES.effectUnavailable)
        }

        const applied = effects.setMode(guildId, mode)

        emitState(queue)

        return applied
      })
    },
    async seek(guildId, songId, seconds) {
      await mutations.run(guildId, async () => {
        const queue = requireQueue(guildId)
        const length = seekableLength(guildId, queue, songId)

        await queue.seek(Math.min(Math.max(Math.floor(seconds), 0), Math.floor(length) - 1))
        streamReplaced(queue)
        emitState(queue)
      })
    },
    view(guildId) {
      const queue = player.getQueue(guildId)

      return queue ? viewOf(queue) : null
    },
    status,
  }
}
