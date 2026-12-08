import { describe, expect, test } from 'bun:test'
import { MESSAGES } from '../../messages.ts'
import {
  fakeContext,
  fakeMusic,
  fakeUi,
  silentLog as log,
  testView as view,
} from '../../tests/fixtures.ts'
import { commandBus } from '../bus.ts'
import { parseEffectMode } from '../effects.ts'
import { commands } from '../index.ts'
import { chooseRoute } from '../route.ts'

const bus = commandBus({ specs: commands, logger: log })

describe('effect requests', () => {
  test('Spanish and English requests name the three sounds', () => {
    expect(parseEffectMode('hacela nightcore')).toBe('nightcore')
    expect(parseEffectMode('acelerala un toque')).toBe('nightcore')
    expect(parseEffectMode('ponela slowed and reverb')).toBe('slowed')
    expect(parseEffectMode('mas lenta con reverb')).toBe('slowed')
    expect(parseEffectMode('volvé a la original')).toBe('original')
    expect(parseEffectMode('back to normal')).toBe('original')
    expect(parseEffectMode('make it nightcore')).toBe('nightcore')
    expect(parseEffectMode('ponela voz de ardilla')).toBe('chipmunk')
    expect(parseEffectMode('chipmunk')).toBe('chipmunk')
    expect(parseEffectMode('slow it down with reverb')).toBe('slowed')
    expect(parseEffectMode('poné un tema tranquilo')).toBeNull()
    expect(parseEffectMode('background music')).toBeNull()
  })

  test('the command applies the requested sound and confirms it', async () => {
    const ui = fakeUi()
    const applied: Array<string> = []
    const music = fakeMusic({
      view: () => view(),
      async setEffect(_guildId, mode) {
        applied.push(mode)

        return mode
      },
    })

    const outcome = await bus.run(
      'effect',
      { mode: 'nightcore' },
      fakeContext({ ui, services: { music } }),
    )

    expect(outcome).toEqual({ kind: 'ok', data: { mode: 'nightcore' } })
    expect(applied).toEqual(['nightcore'])
    expect(ui.replies).toEqual([MESSAGES.effectNightcore])
    expect(ui.acks()).toBe(0)
  })

  test('an unknown sound is refused without touching the music', async () => {
    const ui = fakeUi()
    const music = fakeMusic({ view: () => view() })

    const outcome = await bus.run(
      'effect',
      { mode: 'robot' },
      fakeContext({ ui, services: { music } }),
    )

    expect(outcome).toEqual({ kind: 'refused', message: MESSAGES.effectUnknown })
    expect(ui.errors).toEqual([MESSAGES.effectUnknown])
    expect(music.calls).not.toContain('setEffect')
  })

  test('the command needs a queue and the listener in the bot voice channel', async () => {
    const empty = fakeUi()

    expect(await bus.run('effect', { mode: 'slowed' }, fakeContext({ ui: empty }))).toEqual({
      kind: 'refused',
      message: MESSAGES.nothingPlaying,
    })
    expect(empty.errors).toEqual([MESSAGES.nothingPlaying])
  })

  test('the router extracts the sound from the sentence', () => {
    const context = fakeContext({ services: { music: fakeMusic({ view: () => view() }) } })
    const route = chooseRoute(bus, 'ponela slowed and reverb', 'effect', context)

    expect(route?.spec.name).toBe('effect')
    expect(route?.args).toEqual({ mode: 'slowed' })
  })

  test('the DJ sees an effect tool with the four sounds', () => {
    const tool = bus.tools.find((candidate) => candidate.name === 'effect')

    expect(tool?.parameters).toMatchObject({
      properties: { mode: { enum: ['original', 'nightcore', 'slowed', 'chipmunk'] } },
      required: ['mode'],
    })
  })
})
