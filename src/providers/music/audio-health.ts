import type { Clock } from '../../core/clock.ts'
import type { Logger } from '../../core/logger.ts'
import type { EffectStreamStats } from './effects/output.ts'
import type { PacingStats } from './pacing.ts'
import process from 'node:process'

const SAMPLE_MS = 40
const STALL_MS = 40
const STALL_LOG_MS = 100
const STALL_LOG_COOLDOWN_MS = 10_000

export interface PingSample {
  readonly ws: number | undefined
  readonly udp: number | undefined
}

export interface AudioHealthSession {
  readonly guildId: string
  readonly title: string
  readonly ping: () => PingSample
  readonly pacing?: () => PacingStats
  readonly effectStats?: () => EffectStreamStats | null
}

export type AudioEndReason = 'finished' | 'skipped' | 'stopped' | 'error'

export interface AudioHealth {
  start: (session: AudioHealthSession) => void
  end: (guildId: string, reason: AudioEndReason) => void
  dispose: () => void
}

interface Counters {
  lagMax: number
  stalls: number
  udpMax: number
  wsMax: number
  udpSeen: boolean
  wsSeen: boolean
}

interface Entry {
  readonly session: AudioHealthSession
  readonly counters: Counters
  readonly pacingStart: PacingStats | null
  readonly cpuStart: NodeJS.CpuUsage
}

function freshest(current: number, value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return current
  }

  return Math.max(current, Math.round(value))
}

export function audioHealth(deps: { clock: Clock; logger: Logger }): AudioHealth {
  const { clock, logger } = deps
  const entries = new Map<string, Entry>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let dueAt = 0
  let lastStallLogAt = Number.NEGATIVE_INFINITY

  function samplePings(): void {
    for (const entry of entries.values()) {
      const ping = entry.session.ping()

      if (ping.udp !== undefined) {
        entry.counters.udpSeen = true
        entry.counters.udpMax = freshest(entry.counters.udpMax, ping.udp)
      }

      if (ping.ws !== undefined) {
        entry.counters.wsSeen = true
        entry.counters.wsMax = freshest(entry.counters.wsMax, ping.ws)
      }
    }
  }

  function schedule(): void {
    dueAt = clock.now() + SAMPLE_MS
    timer = setTimeout(tick, SAMPLE_MS)
    timer.unref()
  }

  function tick(): void {
    timer = null

    const now = clock.now()
    const lagMs = Math.max(0, Math.round(now - dueAt))

    for (const { counters } of entries.values()) {
      counters.lagMax = Math.max(counters.lagMax, lagMs)

      if (lagMs > STALL_MS) {
        counters.stalls += 1
      }
    }

    if (lagMs > STALL_LOG_MS && now - lastStallLogAt >= STALL_LOG_COOLDOWN_MS) {
      lastStallLogAt = now
      logger.warn('music.loop_stall', { lagMs })
    }

    samplePings()

    if (entries.size > 0) {
      schedule()
    }
  }

  function stop(): void {
    if (timer !== null) {
      clearTimeout(timer)
    }

    timer = null
  }

  return {
    start(session) {
      entries.set(session.guildId, {
        session,
        counters: { lagMax: 0, stalls: 0, udpMax: 0, wsMax: 0, udpSeen: false, wsSeen: false },
        pacingStart: session.pacing?.() ?? null,
        cpuStart: process.cpuUsage(),
      })

      samplePings()

      if (timer === null) {
        schedule()
      }
    },
    end(guildId, reason) {
      const entry = entries.get(guildId)

      if (entry === undefined) {
        return
      }

      entries.delete(guildId)
      samplePings()

      const pacing = entry.session.pacing?.()
      const effect = entry.session.effectStats?.() ?? null
      const cpu = process.cpuUsage(entry.cpuStart)
      const memory = process.memoryUsage()

      logger.info('music.audio_health', {
        guildId,
        title: entry.session.title,
        reason,
        loopLagMaxMs: entry.counters.lagMax,
        loopStalls: entry.counters.stalls,
        udpPingMaxMs: entry.counters.udpMax,
        udpPingSeen: entry.counters.udpSeen,
        wsPingMaxMs: entry.counters.wsMax,
        wsPingSeen: entry.counters.wsSeen,
        pacingDrops: pacing === undefined ? 0 : pacing.dropped - (entry.pacingStart?.dropped ?? 0),
        pacingMaxGapMs: pacing?.maxGapMs ?? 0,
        pacingUnderruns:
          pacing === undefined ? 0 : pacing.underruns - (entry.pacingStart?.underruns ?? 0),
        effectMaxProcessMs: effect?.maxProcessMs ?? 0,
        effectAvgProcessMs:
          effect === null || effect.chunks === 0
            ? 0
            : Math.round((effect.processMs / effect.chunks) * 10) / 10,
        effectFaulted: effect?.faulted ?? false,
        cpuUserMs: Math.round(cpu.user / 1000),
        cpuSystemMs: Math.round(cpu.system / 1000),
        rssMb: Math.round(memory.rss / 1_048_576),
        heapMb: Math.round(memory.heapUsed / 1_048_576),
      })

      if (entries.size === 0) {
        stop()
      }
    },
    dispose() {
      entries.clear()
      stop()
    },
  }
}
