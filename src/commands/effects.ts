import type { JsonRecord } from '../core/json.ts'
import type { EffectMode } from '../ports/music.ts'
import type { QueueSpec } from './spec.ts'
import { UserError } from '../core/errors.ts'
import { MESSAGES } from '../messages.ts'
import { isEffectMode } from '../ports/music.ts'
import { requireSameVoiceChannel } from './voice.ts'

const ORIGINAL =
  /\b(original|normal|default|reset|off|sin efecto|quita|quitale|sacale|saca el efecto|volve|volver|back|as it was)\b/
const NIGHTCORE = /\b(nightcore|night core|acelera\w*|mas rapido|mas rapida|faster|speed up)\b/
const CHIPMUNK = /\b(chipmunk|chip monk|ardilla|ardillita)\b/
const SLOWED = /\b(slowed|slow\w*|reverb\w*|mas lento|mas lenta|lenta|lento|ralentiza\w*)\b/

export function parseEffectMode(text: string): EffectMode | null {
  const normalized = text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()

  if (ORIGINAL.test(normalized)) {
    return 'original'
  }

  if (NIGHTCORE.test(normalized)) {
    return 'nightcore'
  }

  if (CHIPMUNK.test(normalized)) {
    return 'chipmunk'
  }

  if (SLOWED.test(normalized)) {
    return 'slowed'
  }

  return null
}

function modeFrom(value: unknown): EffectMode | null {
  if (typeof value !== 'string') {
    return null
  }

  const normalized = value.trim().toLowerCase()

  if (isEffectMode(normalized)) {
    return normalized
  }

  return parseEffectMode(normalized)
}

function confirmation(mode: EffectMode): string {
  if (mode === 'nightcore') {
    return MESSAGES.effectNightcore
  }

  if (mode === 'slowed') {
    return MESSAGES.effectSlowed
  }

  if (mode === 'chipmunk') {
    return MESSAGES.effectChipmunk
  }

  return MESSAGES.effectOriginal
}

export const effect: QueueSpec = {
  name: 'effect',
  description:
    'Change how the current song sounds without restarting it: original, nightcore (faster and higher), chipmunk (pitched up without speeding up) or slowed + reverb (slower and lower with a hall). Users say: hacela nightcore, ponela slowed and reverb, volve a la original, normal, mas lenta con reverb, acelerala, ponela voz de ardilla.',
  requiresQueue: true,
  authorize: requireSameVoiceChannel,
  parameters: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['original', 'nightcore', 'slowed', 'chipmunk'],
        description: 'The sound of the current song.',
      },
    },
    required: ['mode'],
    additionalProperties: false,
  },
  parse: (text): JsonRecord | null => {
    const mode = parseEffectMode(text)

    return mode === null ? null : { mode }
  },
  async run(args, context) {
    const mode = modeFrom(args.mode)

    if (mode === null) {
      throw new UserError(MESSAGES.effectUnknown)
    }

    const songId = typeof args.songId === 'string' ? args.songId : undefined
    const applied = await context.services.music.setEffect(context.guildId, mode, songId)

    return { mode: applied }
  },
  confirm(data) {
    return isEffectMode(data.mode) ? confirmation(data.mode) : null
  },
}
