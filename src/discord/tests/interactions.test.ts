import type { Interaction } from 'discord.js'
import type { Logger } from '../../core/logger.ts'
import type { MusicPort } from '../../ports/music.ts'
import type { MusicRecorder } from '../../tests/fixtures.ts'
import type { SlotRecorder } from './fakes.ts'
import { describe, expect, test } from 'bun:test'
import { MessageFlags } from 'discord.js'
import { commandBus } from '../../commands/bus.ts'
import { commands } from '../../commands/index.ts'
import { UserError } from '../../core/errors.ts'
import { MESSAGES } from '../../messages.ts'
import {
  captureLog,
  fakeMember,
  fakeMusic,
  fakeSettings,
  fakeVoice,
  silentLog as log,
  queueOf,
  testTrack as track,
  testView as view,
} from '../../tests/fixtures.ts'
import { interactionHandler } from '../interactions.ts'
import { buttonsOf, cardText, contentOf, fakeChannel, fakeInteraction, fakeSlot } from './fakes.ts'

interface ButtonSetup {
  readonly handler: (interaction: Interaction) => Promise<void>
  readonly music: MusicRecorder
  readonly slot: SlotRecorder
}

function setup(
  options: { music?: MusicRecorder; slot?: SlotRecorder; logger?: Logger } = {},
): ButtonSetup {
  const music = options.music ?? fakeMusic()
  const slot = options.slot ?? fakeSlot()
  const logger = options.logger ?? log
  const handler = interactionHandler({
    bus: commandBus({ specs: commands, logger }),
    music,
    settings: fakeSettings(),
    slot,
    logger,
  })

  return { handler, music, slot }
}

function rejectingWith(message: string): () => Promise<never> {
  return async () => {
    throw new Error(message)
  }
}

describe('now-playing buttons', () => {
  test('clear asks for confirmation before touching the music', async () => {
    const recorder = fakeInteraction({ customId: 'np:clear' })
    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }) })

    await handler(recorder.interaction)

    const reply = recorder.replies[0]

    expect(contentOf(reply)).toBe(MESSAGES.clearConfirm)
    expect(reply).toMatchObject({ flags: MessageFlags.Ephemeral })
    expect(recorder.deferredUpdates()).toBe(0)
    expect(music.calls).not.toContain('stop')
  })

  test('the confirmation clear stops the music and marks the message', async () => {
    const recorder = fakeInteraction({ customId: 'nc:clear:yes' })
    const calls: Array<[string, { resetStation?: boolean } | undefined]> = []
    const music = fakeMusic({
      view: () => view(),
      async stop(guildId, options) {
        calls.push([guildId, options])
      },
    })
    const { handler } = setup({ music })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(contentOf(recorder.editReplies[0])).toBe(MESSAGES.cleared)
    expect(calls).toEqual([['123456789012345678', { resetStation: true }]])
  })

  test('a refused clear says why once and only closes the prompt', async () => {
    const member = fakeMember({ voiceChannel: fakeVoice('7'), botVoiceChannel: fakeVoice('8') })
    const recorder = fakeInteraction({ customId: 'nc:clear:yes', member })
    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }) })

    await handler(recorder.interaction)

    expect(music.calls).not.toContain('stop')
    expect(recorder.editReplies.map(contentOf)).not.toContain(MESSAGES.sameVoiceChannel)
    expect(recorder.followUps.map(contentOf)).toContain(MESSAGES.sameVoiceChannel)
  })

  test('a failed confirmation edit does not report the clear as failed', async () => {
    const { logger, events: warnings } = captureLog()
    const recorder = fakeInteraction({ customId: 'nc:clear:yes', failEditReply: true })
    const { handler } = setup({ music: fakeMusic({ view: () => view() }), logger })

    await handler(recorder.interaction)

    expect(recorder.followUps).toEqual([])
    expect(warnings).toEqual(['discord.clear_feedback_failed'])
  })

  test('radio announces the mode in an ephemeral follow-up', async () => {
    const recorder = fakeInteraction({ customId: 'np:radio' })
    const { handler } = setup({ music: fakeMusic({ view: () => view(), radio: async () => true }) })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(recorder.replies).toEqual([])
    expect(recorder.followUps).toHaveLength(1)
    expect(recorder.followUps[0]?.content).toBe(MESSAGES.radioEnabled)
    expect(recorder.followUps[0]?.flags).toBe(MessageFlags.Ephemeral)
  })

  test('cancelling keeps playing', async () => {
    const recorder = fakeInteraction({ customId: 'nc:clear:no' })
    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }) })

    await handler(recorder.interaction)

    expect(contentOf(recorder.editReplies[0])).toBe(MESSAGES.clearCancelled)
    expect(music.calls).not.toContain('stop')
  })

  test('confirming with nothing playing says so', async () => {
    const recorder = fakeInteraction({ customId: 'nc:clear:yes' })
    const { handler, music } = setup()

    await handler(recorder.interaction)

    expect(contentOf(recorder.editReplies[0])).toBe(MESSAGES.nothingPlaying)
    expect(music.calls).not.toContain('stop')
  })

  test('a now-playing button without a queue says so and does not defer', async () => {
    const recorder = fakeInteraction({ customId: 'np:skip' })
    const { handler, slot } = setup()

    await handler(recorder.interaction)

    expect(contentOf(recorder.replies[0])).toBe(MESSAGES.nothingPlaying)
    expect(recorder.deferredUpdates()).toBe(0)
    expect(slot.shown).toEqual([])
  })

  test('toggle defers first and then toggles', async () => {
    const recorder = fakeInteraction({ customId: 'np:toggle' })
    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }) })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(music.calls).toContain('toggle')
    expect(recorder.followUps).toEqual([])
  })

  test('an effect button applies the sound and confirms it', async () => {
    const recorder = fakeInteraction({ customId: 'np:effect:nightcore:Song 1' })
    const applied: Array<string> = []
    const { handler } = setup({
      music: fakeMusic({
        view: () => view(),
        async setEffect(_guildId, mode, songId) {
          applied.push(`${mode}:${songId ?? ''}`)

          return mode
        },
      }),
    })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(applied).toEqual(['nightcore:Song 1'])
    expect(recorder.followUps[0]?.content).toBe(MESSAGES.effectNightcore)
  })

  test('the queue button posts the public queue card', async () => {
    const channel = fakeChannel('2').channel
    const recorder = fakeInteraction({ customId: 'np:queue', channel })
    const current = view({ size: 2 })
    const { handler, slot } = setup({ music: fakeMusic({ view: () => current }) })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(slot.shown).toHaveLength(1)
    expect(slot.shown[0]?.view).toBe(current)
    expect(slot.shown[0]?.channel).toBe(channel)
  })

  test('a timeline button jumps the song it was drawn for', async () => {
    const seeks: Array<[string, string, number]> = []
    const recorder = fakeInteraction({ customId: 'np:seek:40:abc' })
    const { handler } = setup({
      music: fakeMusic({
        view: () => view({ current: track({ id: 'abc', durationSeconds: 200 }) }),
        async seek(guildId, songId, seconds) {
          seeks.push([guildId, songId, seconds])
        },
      }),
    })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(seeks).toEqual([['123456789012345678', 'abc', 40]])
    expect(recorder.followUps).toEqual([])
  })

  test('a timeline button refused by the engine says why, only to the clicker', async () => {
    const recorder = fakeInteraction({ customId: 'np:seek:40:abc' })
    const { handler } = setup({
      music: fakeMusic({
        view: () => view({ current: track({ id: 'next' }) }),
        async seek() {
          throw new UserError(MESSAGES.seekStale)
        },
      }),
    })

    await handler(recorder.interaction)

    expect(contentOf(recorder.followUps[0])).toBe(MESSAGES.seekStale)
    expect(recorder.followUps[0]?.flags).toBe(MessageFlags.Ephemeral)
  })

  test('a timeline button needs the member in the voice channel', async () => {
    const member = fakeMember({ voiceChannel: fakeVoice('7'), botVoiceChannel: fakeVoice('8') })
    const recorder = fakeInteraction({ customId: 'np:seek:40:abc', member })
    const { handler, music } = setup({
      music: fakeMusic({ view: () => view({ current: track({ id: 'abc' }) }) }),
    })

    await handler(recorder.interaction)

    expect(music.calls).not.toContain('seek')
    expect(contentOf(recorder.followUps[0])).toBe(MESSAGES.sameVoiceChannel)
  })

  test('an unknown now-playing button only acknowledges', async () => {
    const recorder = fakeInteraction({ customId: 'np:nope' })
    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }) })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(music.calls).toEqual([])
  })

  test('a user error from a button is ephemeral', async () => {
    const recorder = fakeInteraction({ customId: 'np:skip' })
    const { handler } = setup({
      music: fakeMusic({
        view: () => view(),
        async skip() {
          throw new UserError('No puedo saltar.')
        },
      }),
    })

    await handler(recorder.interaction)

    expect(contentOf(recorder.followUps[0])).toBe('No puedo saltar.')
  })

  test('an unexpected button failure surfaces the generic message', async () => {
    const recorder = fakeInteraction({ customId: 'np:skip' })
    const { handler } = setup({
      music: fakeMusic({
        view: () => view(),
        async skip() {
          throw new Error('provider exploded')
        },
      }),
    })

    await handler(recorder.interaction)

    expect(contentOf(recorder.followUps[0])).toBe(MESSAGES.genericError)
  })

  test('a failure report Discord rejects is logged as a warning', async () => {
    const warnings: Array<string> = []
    const logger: Logger = {
      debug: () => {},
      info: () => {},
      warn: (event) => warnings.push(event),
      error: () => {},
      child: () => logger,
    }
    const recorder = fakeInteraction({ customId: 'np:skip' })
    const rejected = rejectingWith('Unknown interaction')

    Object.assign(recorder.interaction, { followUp: rejected, reply: rejected })

    const { handler } = setup({
      music: fakeMusic({
        view: () => view(),
        async skip() {
          throw new Error('provider exploded')
        },
      }),
      logger,
    })

    await handler(recorder.interaction)

    expect(warnings).toEqual(['discord.failure_report_failed'])
  })

  test('a member fetch Discord rejects is logged and the clicker gets the generic message', async () => {
    const { logger, events: warnings } = captureLog()
    const recorder = fakeInteraction({ customId: 'np:skip' })
    const rejected = rejectingWith('Unknown Member')

    Object.assign(recorder.interaction, { member: null, guild: { members: { fetch: rejected } } })

    const { handler, music } = setup({ music: fakeMusic({ view: () => view() }), logger })

    await handler(recorder.interaction)

    expect(warnings).toEqual(['discord.member_fetch_failed'])
    expect(contentOf(recorder.followUps[0])).toBe(MESSAGES.genericError)
    expect(music.calls).not.toContain('skip')
  })

  test('a missing guild is ignored', async () => {
    const recorder = fakeInteraction({ customId: 'np:clear', guildId: null })
    const { handler } = setup()

    await handler(recorder.interaction)

    expect(recorder.replies).toEqual([])
    expect(recorder.deferredUpdates()).toBe(0)
  })

  test('non-button interactions are ignored', async () => {
    const recorder = fakeInteraction({ customId: 'np:clear' })
    const notAButton = Object.assign(recorder.interaction, { isButton: () => false })
    const { handler } = setup()

    await handler(notAButton)

    expect(recorder.replies).toEqual([])
    expect(recorder.deferredUpdates()).toBe(0)
  })
})

describe('queue pagination', () => {
  test('next edits the card to the second page', async () => {
    const recorder = fakeInteraction({ customId: 'nq:next:1' })
    const { handler } = setup({ music: fakeMusic({ view: () => queueOf(15) }) })

    await handler(recorder.interaction)

    const message = recorder.edits[0]

    expect(recorder.deferredUpdates()).toBe(1)
    expect(cardText(message)).toContain('Page 2 of 2')
    expect(message?.content).toBeNull()
    expect(message?.embeds).toEqual([])
    expect(message?.allowedMentions).toEqual({ parse: [] })

    const buttons = message ? buttonsOf(message) : []

    expect(buttons.map((button) => button.customId)).toEqual(['nq:prev:2', 'nq:next:2'])
    expect(buttons[0]?.disabled).toBe(false)
    expect(buttons[1]?.disabled).toBe(true)
  })

  test('previous on the first page stays on the first page', async () => {
    const recorder = fakeInteraction({ customId: 'nq:prev:1' })
    const { handler } = setup({ music: fakeMusic({ view: () => queueOf(15) }) })

    await handler(recorder.interaction)

    expect(cardText(recorder.edits[0])).toContain('Page 1 of 2')
  })

  test('pagination with nothing playing replaces the card with the reason', async () => {
    const recorder = fakeInteraction({ customId: 'nq:next:1' })
    const { handler } = setup()

    await handler(recorder.interaction)

    const edit = recorder.edits[0]

    expect(cardText(edit)).toBe(MESSAGES.nothingPlaying)
    expect(edit?.flags).toBe(MessageFlags.IsComponentsV2)
    expect(edit?.content).toBeNull()
    expect(edit?.embeds).toEqual([])
    expect(edit?.allowedMentions).toEqual({ parse: [] })
  })

  test('a page that is not a number only acknowledges', async () => {
    const recorder = fakeInteraction({ customId: 'nq:next:not-a-number' })
    const { handler } = setup({ music: fakeMusic({ view: () => queueOf(15) }) })

    await handler(recorder.interaction)

    expect(recorder.deferredUpdates()).toBe(1)
    expect(recorder.edits).toEqual([])
  })
})

describe('buttons while the bot is in voice', () => {
  const inVoice: Pick<MusicPort, 'status'> = {
    status: () => ({ state: 'playing', playbackDurationMs: 0 }),
  }

  test('a confirmation in voice sends no follow-up', async () => {
    const recorder = fakeInteraction({ customId: 'np:radio' })
    let toggled = 0
    const { handler } = setup({
      music: fakeMusic({
        ...inVoice,
        view: () => view(),
        async radio() {
          toggled++

          return true
        },
      }),
    })

    await handler(recorder.interaction)

    expect(toggled).toBe(1)
    expect(recorder.deferredUpdates()).toBe(1)
    expect(recorder.followUps).toEqual([])
    expect(recorder.replies).toEqual([])
  })

  test('a refusal in voice is still sent', async () => {
    const recorder = fakeInteraction({
      customId: 'np:radio',
      member: fakeMember({ voiceChannel: null, botVoiceChannel: fakeVoice() }),
    })
    const { handler, music } = setup({ music: fakeMusic({ ...inVoice, view: () => view() }) })

    await handler(recorder.interaction)

    expect(music.calls).toEqual([])
    expect(recorder.followUps).toEqual([
      { content: MESSAGES.sameVoiceChannel, flags: MessageFlags.Ephemeral },
    ])
  })
})
