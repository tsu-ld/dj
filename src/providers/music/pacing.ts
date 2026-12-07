import type { Logger } from '../../core/logger.ts'
import { performance } from 'node:perf_hooks'

export interface PacingStats {
  readonly dropped: number
  readonly maxGapMs: number
  readonly underruns: number
}

export interface FramePacing {
  patch: (player: unknown) => void
  stats: () => PacingStats
}

const FRAME_MS = 20
const JITTER_MS = 3
const STALL_LATENESS_MS = 80
const DROP_LOG_COOLDOWN_MS = 5000

function isVoidFunction(value: unknown): value is (...args: Array<unknown>) => void {
  return typeof value === 'function'
}

function descriptorOf(player: unknown, key: string): PropertyDescriptor | undefined {
  if (typeof player !== 'object' || player === null) {
    return undefined
  }

  let target: object = player

  for (;;) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)

    if (descriptor !== undefined) {
      return descriptor
    }

    const prototype: unknown = Object.getPrototypeOf(target)

    if (typeof prototype !== 'object' || prototype === null) {
      return undefined
    }

    target = prototype
  }
}

// WORKAROUND(https://github.com/discordjs/discord.js/blob/%40discordjs/voice%400.19.2/packages/voice/src/audio/AudioPlayer.ts#L124-L158): after an event-loop stall the global 20 ms clock prepares and dispatches every missed frame as fast as it can, which reaches Discord as fast-forward playback; each player method now runs on its own 20 ms deadline and drops the overdue cycles instead. Goes when the player paces from wall time.
export function framePacing(deps: { logger: Logger; now?: () => number }): FramePacing {
  const now = deps.now ?? (() => performance.now())
  const patched = new WeakSet<object>()
  let dropped = 0
  let maxGapMs = 0
  let underruns = 0
  let lastLogAt = Number.NEGATIVE_INFINITY

  function logDrop(gap: number): void {
    if (now() - lastLogAt < DROP_LOG_COOLDOWN_MS) {
      return
    }

    lastLogAt = now()
    deps.logger.warn('music.pacing_drop', { gapMs: Math.round(gap), dropped })
  }

  function guard(
    player: unknown,
    original: (...args: Array<unknown>) => void,
    prepare: boolean,
  ): () => void {
    let suppressUntil: number | null = null
    let lastAt: number | null = null
    let lastMissed = 0

    return function (): void {
      const at = now()

      if (suppressUntil !== null) {
        if (at + JITTER_MS < suppressUntil) {
          dropped++
          logDrop(Math.max(0, at - (suppressUntil - FRAME_MS)))

          return
        }

        suppressUntil = null
      } else if (lastAt !== null && at - lastAt >= FRAME_MS + STALL_LATENESS_MS) {
        suppressUntil = at + FRAME_MS
      }

      const gap = lastAt === null ? 0 : at - lastAt

      lastAt = at
      maxGapMs = Math.max(maxGapMs, gap)

      if (prepare) {
        const stateDescriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(
          player,
          '_state',
        )
        const state: unknown = stateDescriptor?.value
        const missed =
          typeof state === 'object' && state !== null && 'missedFrames' in state
            ? state.missedFrames
            : undefined

        if (typeof missed === 'number') {
          if (missed > lastMissed) {
            underruns += missed - lastMissed
          }

          lastMissed = missed
        }
      }

      original.call(player)
    }
  }

  function patchMethod(player: unknown, key: '_stepDispatch' | '_stepPrepare'): boolean {
    const descriptor = descriptorOf(player, key)
    const original: unknown = descriptor?.value

    if (!isVoidFunction(original)) {
      return false
    }

    Object.defineProperty(player, key, { value: guard(player, original, key === '_stepPrepare') })

    return true
  }

  function patch(player: unknown): void {
    if (typeof player !== 'object' || player === null || patched.has(player)) {
      return
    }

    const dispatch = patchMethod(player, '_stepDispatch')
    const prepare = patchMethod(player, '_stepPrepare')

    if (dispatch || prepare) {
      patched.add(player)
    }
  }

  return {
    patch,
    stats() {
      return { dropped, maxGapMs, underruns }
    },
  }
}
