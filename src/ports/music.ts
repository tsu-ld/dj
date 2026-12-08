import type { GuildMember, GuildTextBasedChannel, VoiceBasedChannel } from 'discord.js'

export type EffectMode = 'original' | 'nightcore' | 'slowed' | 'chipmunk'

export const EFFECT_LABELS: Readonly<Record<EffectMode, string>> = {
  original: 'Original',
  nightcore: 'Nightcore',
  slowed: 'Slowed + reverb',
  chipmunk: 'Chipmunk',
}

export function isEffectMode(value: unknown): value is EffectMode {
  return value === 'original' || value === 'nightcore' || value === 'slowed' || value === 'chipmunk'
}

export function effectLabel(mode: EffectMode): string {
  return EFFECT_LABELS[mode]
}

export interface Track {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly durationSeconds: number
  readonly isLive: boolean
  readonly thumbnail: string | null
  readonly requestedBy: string | null
  readonly requesterId: string | null
  readonly artist: string | null
  readonly fromRadio: boolean
}

export interface Listener {
  readonly id: string
  readonly name: string
}

export interface QueueView {
  readonly current: Track | null
  readonly upcoming: ReadonlyArray<Track>
  readonly paused: boolean
  readonly radio: boolean
  readonly effect: EffectMode
  readonly size: number
}

interface PlayRequestFrom {
  readonly member: GuildMember
  readonly voiceChannel: VoiceBasedChannel
  readonly textChannel: GuildTextBasedChannel
}

export type PlayRequest = PlayRequestFrom &
  (
    | { readonly kind: 'text'; readonly value: string }
    | { readonly kind: 'tracks'; readonly value: ReadonlyArray<string> }
  )

export interface PlayResult {
  readonly added: number
  readonly first: string | null
  readonly dropped: number
}

export interface BeforeStreamInput {
  readonly guildId: string
  readonly view: QueueView
}

export interface MusicEventMap {
  trackQueued: {
    guildId: string
    track: Track
    view: QueueView
    textChannel: GuildTextBasedChannel | null
  }
  playlistQueued: { guildId: string; view: QueueView; textChannel: GuildTextBasedChannel | null }
  trackStarted: { guildId: string; view: QueueView; textChannel: GuildTextBasedChannel | null }
  stateChanged: { guildId: string; view: QueueView; textChannel: GuildTextBasedChannel | null }
  trackSkipped: { guildId: string; track: Track; by: Listener }
  queueEnded: { guildId: string }
  queueCleared: { guildId: string; resetStation: boolean }
  playbackError: {
    guildId: string
    songId: string | null
    textChannel: GuildTextBasedChannel | null
    cleanupAfterError: boolean
  }
  disconnected: { guildId: string }
}

export interface PlaybackStatus {
  readonly state: 'idle' | 'playing' | 'paused'
  readonly playbackDurationMs: number
}

export interface AudioOverMusic {
  playClip: (guildId: string, filePath: string) => Promise<boolean>
}

export interface MusicPort {
  play: (request: PlayRequest) => Promise<PlayResult>
  pause: (guildId: string) => Promise<void>
  resume: (guildId: string) => Promise<void>
  toggle: (guildId: string) => Promise<boolean>
  skip: (guildId: string, by: Listener) => Promise<void>
  stop: (guildId: string, options?: { resetStation?: boolean }) => Promise<void>
  shuffle: (guildId: string) => Promise<void>
  remove: (guildId: string, position: number, by: Listener) => Promise<string>
  radio: (guildId: string) => Promise<boolean>
  setEffect: (guildId: string, mode: EffectMode, songId?: string) => Promise<EffectMode>
  effect: (guildId: string) => EffectMode
  seek: (guildId: string, songId: string, seconds: number) => Promise<void>
  view: (guildId: string) => QueueView | null
  status: (guildId: string) => PlaybackStatus | null
  readonly audio: AudioOverMusic
  on: <K extends keyof MusicEventMap>(
    event: K,
    listener: (payload: MusicEventMap[K]) => void,
  ) => () => void
  dispose: () => Promise<void>
}
