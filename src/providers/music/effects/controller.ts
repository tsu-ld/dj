import type { EffectMode } from '../../../ports/music.ts'
import type { EffectStreamStats } from './output.ts'
import { EffectStream } from './stream.ts'

export interface PlaybackEntry {
  readonly id: string
}

interface Session {
  song: PlaybackEntry | null
  mode: EffectMode
  stream: EffectStream | null
  faulted: boolean
}

export interface EffectController {
  begin: (guildId: string, song: PlaybackEntry | null, seekSeconds: number) => EffectStream
  modeOf: (guildId: string) => EffectMode
  streamOf: (guildId: string) => EffectStream | null
  setMode: (guildId: string, mode: EffectMode) => EffectMode
  sourceSeconds: (guildId: string) => number | null
  stats: (guildId: string) => EffectStreamStats | null
  fail: (guildId: string) => void
  clear: (guildId: string) => void
  dispose: () => void
}

export function effectController(): EffectController {
  const sessions = new Map<string, Session>()

  function sessionOf(guildId: string): Session {
    const current = sessions.get(guildId)

    if (current !== undefined) {
      return current
    }

    const fresh: Session = { song: null, mode: 'original', stream: null, faulted: false }

    sessions.set(guildId, fresh)

    return fresh
  }

  return {
    begin(guildId, song, seekSeconds) {
      const session = sessionOf(guildId)

      if (session.song !== song) {
        session.song = song
        session.mode = 'original'
      }

      if (session.faulted) {
        session.mode = 'original'
        session.faulted = false
      }

      const stream = new EffectStream({
        mode: session.mode,
        sourceOffsetSeconds: seekSeconds,
      })

      session.stream = stream

      return stream
    },
    modeOf(guildId) {
      const session = sessions.get(guildId)

      return session === undefined || session.faulted || session.stream?.faulted === true
        ? 'original'
        : session.mode
    },
    streamOf(guildId) {
      const session = sessions.get(guildId)

      return session === undefined || session.faulted ? null : session.stream
    },
    setMode(guildId, mode) {
      const session = sessionOf(guildId)

      session.mode = mode
      session.stream?.setMode(mode)

      return mode
    },
    sourceSeconds(guildId) {
      const session = sessions.get(guildId)

      if (
        session === undefined ||
        session.stream === null ||
        session.faulted ||
        session.stream.faulted
      ) {
        return null
      }

      return session.stream.heardSeconds()
    },
    stats(guildId) {
      return sessions.get(guildId)?.stream?.stats() ?? null
    },
    fail(guildId) {
      const session = sessionOf(guildId)

      session.faulted = true
      session.mode = 'original'
    },
    clear(guildId) {
      const session = sessions.get(guildId)

      if (session === undefined) {
        return
      }

      session.stream?.destroy()
      sessions.delete(guildId)
    },
    dispose() {
      for (const session of sessions.values()) {
        session.stream?.destroy()
      }

      sessions.clear()
    },
  }
}
