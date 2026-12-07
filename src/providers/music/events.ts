import type { Client, VoiceState } from 'discord.js'
import type { DisTube, Playlist, Queue, Song } from 'distube'
import type { Logger } from '../../core/logger.ts'
import type { QueueView } from '../../ports/music.ts'
import type { AudioEndReason, AudioHealth } from './audio-health.ts'
import type { AudioCache } from './cache.ts'
import type { EffectStreamStats } from './effects/output.ts'
import type { MusicCatalog } from './catalog.ts'
import type { MusicEmitter } from './emitter.ts'
import type { PacingStats } from './pacing.ts'
import { Events as DiscordEvents } from 'discord.js'
import { Events, isVoiceChannelEmpty } from 'distube'
import { errorMessage } from '../../core/errors.ts'
import { addressOf, leavesEmptyChannel, shouldCleanupAfterError } from './queue.ts'

type VoiceOf = Queue['voice']
type StreamOf = NonNullable<VoiceOf['stream']>

interface MusicEvents {
  readonly detach: Array<() => void>
  readonly watchStream: (queue: Queue) => void
}

export function musicEvents(deps: {
  player: DisTube
  client: Client
  catalog: MusicCatalog
  cache: AudioCache
  emitter: MusicEmitter
  forgetStream: (songId: string) => void
  leave: (guildId: string) => void
  viewOf: (queue: Queue) => QueueView
  health: AudioHealth
  pacing?: () => PacingStats
  effectStats?: (guildId: string) => EffectStreamStats | null
  logger: Logger
}): MusicEvents {
  const {
    player,
    client,
    catalog,
    cache,
    emitter,
    forgetStream,
    leave,
    viewOf,
    health,
    pacing = () => ({ dropped: 0, maxGapMs: 0, underruns: 0 }),
    effectStats = () => null,
    logger,
  } = deps
  const lastSong = new Map<string, string>()
  const detach: Array<() => void> = []
  const noted = new WeakSet<StreamOf>()
  const watched = new Map<string, Array<StreamOf>>()
  const guardedVoices = new WeakSet<VoiceOf>()

  // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/core/DisTubeVoice.ts#L178-L183): distube's voice re-emits stream errors, the engine drops its voice listeners with the queue, and an emitter with no error listener throws; the bot keeps one.
  function guardVoice(queue: Queue): void {
    if (guardedVoices.has(queue.voice)) {
      return
    }

    guardedVoices.add(queue.voice)
    queue.voice.on('error', (error: Error) =>
      logger.warn('music.voice_error', { guildId: queue.id, error: errorMessage(error) }),
    )
  }

  function orphanedStreamFailed(guildId: string, stream: StreamOf, error: Error): void {
    const queue = player.getQueue(guildId) ?? null

    if (watched.has(guildId) && queue !== null && queue.voice.stream === stream) {
      return
    }

    logger.warn('music.orphan_stream_failed', { guildId, error: errorMessage(error) })
    stream.kill()
  }

  // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/core/DisTubeVoice.ts#L175-L176): distube moves its only error listener to the next stream, and a paused previous ffmpeg is kept alive with no listener for its late error; every stream keeps one.
  function watchStream(queue: Queue): void {
    const stream = queue.voice.stream

    if (stream === undefined) {
      return
    }

    if (!noted.has(stream)) {
      noted.add(stream)
      stream.on('error', (error: Error) => orphanedStreamFailed(queue.id, stream, error))
    }

    const seen = watched.get(queue.id) ?? []

    if (seen.includes(stream)) {
      return
    }

    seen.push(stream)

    while (seen.length > 2) {
      seen.shift()
    }

    watched.set(queue.id, seen)
  }

  function onAddSong(queue: Queue, song: Song): void {
    const track = catalog.trackOf(song)

    logger.info('music.song_added', { guildId: queue.id, title: track.title })
    emitter.emit('trackQueued', { ...addressOf(queue), track, view: viewOf(queue) })
  }

  function onAddList(queue: Queue, playlist: Playlist): void {
    const name = playlist.name ?? playlist.url ?? 'Playlist'
    const count = playlist.songs.length

    logger.info('music.playlist_added', { guildId: queue.id, name, count })
    emitter.emit('playlistQueued', { ...addressOf(queue), view: viewOf(queue) })
  }

  function onPlaySong(queue: Queue, song: Song): void {
    const title = song.name ?? song.id

    logger.info('music.playing', { guildId: queue.id, title })
    lastSong.set(queue.id, song.id)
    guardVoice(queue)
    watchStream(queue)
    health.start({
      guildId: queue.id,
      title,
      ping: () => ({ ws: queue.voice.connection.ping.ws, udp: queue.voice.connection.ping.udp }),
      pacing,
      effectStats: () => effectStats(queue.id),
    })
    emitter.emit('trackStarted', { ...addressOf(queue), view: viewOf(queue) })
    cache.prefetch(queue.songs[1], queue.id)
  }

  function ended(guildId: string, reason: AudioEndReason): void {
    health.end(guildId, reason)
    watched.delete(guildId)
  }

  function onFinishSong(queue: Queue): void {
    ended(queue.id, 'finished')
  }

  function queueEnded(event: 'music.queue_finished' | 'music.no_related'): (queue: Queue) => void {
    return (queue) => {
      logger.info(event, { guildId: queue.id })
      emitter.emit('queueEnded', { guildId: queue.id })
      leave(queue.id)
    }
  }

  const onFinish = queueEnded('music.queue_finished')
  const onNoRelated = queueEnded('music.no_related')

  function onDisconnect(queue: Queue): void {
    emitter.emit('disconnected', { guildId: queue.id })
  }

  function onError(error: Error, queue: Queue | undefined, song: Song | undefined): void {
    logger.error('music.playback_error', error, { guildId: queue?.id })

    if (!queue) {
      return
    }

    health.end(queue.id, 'error')

    const lastPlayedSongId = lastSong.get(queue.id)

    if (lastPlayedSongId !== undefined) {
      forgetStream(lastPlayedSongId)
    }

    const cleanup = shouldCleanupAfterError(queue, player.getQueue(queue.id))

    const songId = song?.id ?? lastPlayedSongId ?? null

    emitter.emit('playbackError', { ...addressOf(queue), songId, cleanupAfterError: cleanup })

    if (cleanup) {
      logger.info('music.error_left_queue_empty', { guildId: queue.id })
      leave(queue.id)
    }
  }

  function onVoiceStateUpdate(oldState: VoiceState): void {
    const voice = player.voices.get(oldState.guild.id)

    if (
      !leavesEmptyChannel(
        voice?.channelId ?? null,
        oldState.channelId,
        isVoiceChannelEmpty(oldState),
      )
    ) {
      return
    }

    logger.info('music.channel_empty', { guildId: oldState.guild.id })
    emitter.emit('queueCleared', { guildId: oldState.guild.id, resetStation: false })
    voice?.leave()
  }

  // WORKAROUND(https://github.com/skick1234/DisTube/blob/5.2.3/src/struct/Queue.ts#L433): queue.stop() emits neither FINISH nor DISCONNECT and does not leave voice, so a stop or clear ends the session through the emitter.
  detach.push(
    emitter.on('trackSkipped', ({ guildId }) => ended(guildId, 'skipped')),
    emitter.on('queueCleared', ({ guildId }) => ended(guildId, 'stopped')),
    emitter.on('queueEnded', ({ guildId }) => ended(guildId, 'finished')),
    emitter.on('disconnected', ({ guildId }) => ended(guildId, 'finished')),
  )

  player.on(Events.ADD_SONG, onAddSong)
  detach.push(() => player.off(Events.ADD_SONG, onAddSong))
  player.on(Events.ADD_LIST, onAddList)
  detach.push(() => player.off(Events.ADD_LIST, onAddList))
  player.on(Events.PLAY_SONG, onPlaySong)
  detach.push(() => player.off(Events.PLAY_SONG, onPlaySong))
  player.on(Events.FINISH_SONG, onFinishSong)
  detach.push(() => player.off(Events.FINISH_SONG, onFinishSong))
  player.on(Events.FINISH, onFinish)
  detach.push(() => player.off(Events.FINISH, onFinish))
  player.on(Events.NO_RELATED, onNoRelated)
  detach.push(() => player.off(Events.NO_RELATED, onNoRelated))
  player.on(Events.DISCONNECT, onDisconnect)
  detach.push(() => player.off(Events.DISCONNECT, onDisconnect))
  player.on(Events.ERROR, onError)
  detach.push(() => player.off(Events.ERROR, onError))

  client.on(DiscordEvents.VoiceStateUpdate, onVoiceStateUpdate)
  detach.push(
    () => client.off(DiscordEvents.VoiceStateUpdate, onVoiceStateUpdate),
    () => watched.clear(),
  )

  return { detach, watchStream }
}
