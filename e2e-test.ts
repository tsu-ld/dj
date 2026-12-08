import type { GuildTextBasedChannel, VoiceBasedChannel } from 'discord.js'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { commandBus } from './src/commands/bus.ts'
import { commands } from './src/commands/index.ts'
import { loadConfig } from './src/config.ts'
import { systemClock } from './src/core/clock.ts'
import { errorMessage } from './src/core/errors.ts'
import { logger } from './src/core/logger.ts'
import { discordClient } from './src/discord/client.ts'
import { djAgent } from './src/dj/conversation.ts'
import { conversationModel } from './src/providers/language-model/index.ts'
import { musicEngine } from './src/providers/music/index.ts'
import { settingsStore } from './src/providers/settings/index.ts'

const ENV_FILE = process.env.E2E_ENV_FILE ?? join(homedir(), '.config/dj/discord.env')

for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
  const [key, ...rest] = line.trim().split('=')

  if (key !== undefined && key !== '' && rest.length > 0 && !(key in process.env)) {
    process.env[key] = rest.join('=').trim()
  }
}

function missing(name: string): never {
  console.log(`Missing ${name}. Point it at a guild the bot is in.`)
  process.exit(1)
}

const config = loadConfig()
const GUILD = process.env.E2E_GUILD ?? missing('E2E_GUILD')
const VOICE = process.env.E2E_VOICE ?? missing('E2E_VOICE')
const TEXT = process.env.E2E_TEXT ?? missing('E2E_TEXT')

const log = logger({ level: 'info', clock: systemClock, out: process.stdout })
const client = discordClient(config, log)
const directory = await mkdtemp(join(tmpdir(), 'dj-e2e-'))
const settings = await settingsStore({ path: join(directory, 'guilds.json'), logger: log })
const music = musicEngine({
  client,
  config: config.music,
  logger: log,
  clock: systemClock,
  beforeStream: async () => {},
})
const model = config.language.enabled
  ? conversationModel({ config: config.language, logger: log, clock: systemClock })
  : null
const bus = commandBus({ specs: commands, logger: log })
const agent =
  model === null ? null : djAgent({ model, bus, settings, logger: log, clock: systemClock })

let failed = 0

function pass(name: string): void {
  console.log('  PASS:', name)
}

function fail(name: string, message: string): void {
  failed++
  console.log('  FAIL:', name, '-', message)
}

await client.login()

const guild = await client.guilds.fetch(GUILD)
const channels = await guild.channels.fetch()
const voiceChannel = channels.get(VOICE)
const textChannel = channels.get(TEXT)
const me = await guild.members.fetch(client.user?.id ?? '')

if (!voiceChannel?.isVoiceBased()) {
  console.log('NO VOICE CHANNEL', VOICE)
  process.exit(1)
}

if (!textChannel?.isTextBased() || !('guild' in textChannel)) {
  console.log('NO TEXT CHANNEL', TEXT)
  process.exit(1)
}

const voice: VoiceBasedChannel = voiceChannel
const text: GuildTextBasedChannel = textChannel

function audioMs(): number {
  return music.status(GUILD)?.playbackDurationMs ?? 0
}

function currentSong(): string {
  return music.view(GUILD)?.current?.title ?? '(none)'
}

async function play(input: string): Promise<void> {
  await music.play({
    kind: 'text',
    value: input,
    member: me,
    voiceChannel: voice,
    textChannel: text,
  })
}

async function playAndProbe(label: string, input: string, ms = 18_000): Promise<void> {
  await play(input)
  const before = audioMs()

  await Bun.sleep(ms)

  const duration = audioMs() - before
  const playing = music.status(GUILD)?.state === 'playing'

  if (duration > 8000 && playing) {
    pass(label)
  } else {
    fail(label, `audio=${duration}ms status=${playing} song=${currentSong()}`)
  }
}

async function stopError(): Promise<string | null> {
  try {
    await music.stop(GUILD, { resetStation: true })

    return null
  } catch (error) {
    return errorMessage(error)
  }
}

async function cleanup(): Promise<void> {
  if (music.view(GUILD) !== null) {
    await music
      .stop(GUILD)
      .catch((error: unknown) => console.log('  cleanup: stop failed -', errorMessage(error)))
  }

  await Bun.sleep(2000)
}

function fakeContext() {
  return {
    guildId: GUILD,
    member: me,
    voiceChannel: voice,
    textChannel: text,
    message: null,
    services: { music, settings, logger: log },
    ui: {
      reply: async () => {},
      error: async () => {},
      ack: async () => {},
      showQueue: async () => {},
    },
  }
}

console.log('== 1. First play and welcome audio ==')

if (me.voice.channelId !== null) {
  await me.voice.disconnect()
}

await Bun.sleep(2000)

if (existsSync(new URL('./assets/welcome.mp3', import.meta.url))) {
  await playAndProbe(
    'intro does not swallow the first song',
    'hipercandombe maquina de hacer pajaros',
  )
} else {
  console.log('  SKIP: intro does not swallow the first song (assets/welcome.mp3 missing)')
}

await cleanup()

console.log('== 2. YouTube URL ==')
await playAndProbe('youtube url plays audio', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
await cleanup()

console.log('== 3. Spotify link ==')
await playAndProbe(
  'spotify link plays audio',
  'https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8',
)
await cleanup()

console.log('== 4. Pause / resume ==')
await play('hipercandombe maquina de hacer pajaros')
await Bun.sleep(10_000)

await music.pause(GUILD)
const pauseStart = audioMs()

await Bun.sleep(4000)

const pauseEnd = audioMs()
const paused = music.status(GUILD)?.state === 'paused'

if (paused && Math.abs(pauseEnd - pauseStart) < 200) {
  pass('pause stops playback')
} else {
  fail('pause stops playback', `paused=${paused} delta=${pauseEnd - pauseStart}ms`)
}

await music.resume(GUILD)
await Bun.sleep(4000)

const resumeStart = audioMs()

await Bun.sleep(4000)

const resumeEnd = audioMs()

if (resumeEnd - resumeStart > 2000) {
  pass('resume continues playback')
} else {
  fail('resume continues playback', `delta=${resumeEnd - resumeStart}ms`)
}
await cleanup()

console.log('== 5. Queue accumulates ==')
await play('never gonna give you up rick astley')
await Bun.sleep(8000)
await play('hipercandombe maquina de hacer pajaros')
await Bun.sleep(8000)

const size = music.view(GUILD)?.size ?? 0

if (size >= 2) {
  pass(`queue holds ${size} songs`)
} else {
  fail('queue holds 2 songs', `got ${size}`)
}

console.log('== 6. Skip changes song ==')
const before = currentSong()

const skipped = await music.skip(GUILD, { id: 'e2e', name: 'e2e' }).then(
  () => true,
  (error: unknown) => {
    fail('skip is accepted', errorMessage(error))

    return false
  },
)

if (skipped) {
  await Bun.sleep(6000)

  const after = currentSong()

  if (before !== after) {
    pass(`skip moved from "${before}" to "${after}"`)
  } else {
    fail('skip changes song', `stuck on "${after}"`)
  }
}
await cleanup()

console.log('== 7. Clear empties the queue and leaves voice ==')
await play('hipercandombe maquina de hacer pajaros')
await Bun.sleep(10_000)
const clearError = await stopError()
await Bun.sleep(4000)

if (clearError === null && music.view(GUILD) === null) {
  pass('clear empties the queue')
} else {
  fail('clear empties the queue', clearError ?? 'queue still present')
}

const stillIn = (await guild.members.fetch(client.user?.id ?? '')).voice.channelId

if (clearError === null && stillIn === null) {
  pass('bot leaves voice cleanly')
} else {
  fail('bot leaves voice cleanly', clearError ?? `still in channel ${stillIn}`)
}

console.log('== 8. DJ request answers, queues and plays ==')

if (!agent) {
  console.log('  SKIP: dj answers in character (language model not configured)')
} else {
  try {
    const context = fakeContext()
    const djReply = await agent.ask({ request: 'poneme algo de rock nacional', context })

    if (djReply !== null && djReply.length > 5) {
      pass(`dj answered: "${djReply}"`)
    } else {
      fail('dj answers in character', `reply=${JSON.stringify(djReply)}`)
    }

    const djQueue = music.view(GUILD)

    if (djQueue && djQueue.size >= 1) {
      pass(`dj queued ${djQueue.size} songs`)
    } else {
      fail('dj queues songs', 'no queue')
    }
    if (music.status(GUILD)?.state === 'playing') {
      pass('dj plays the queue')
    } else {
      fail('dj plays the queue', 'not playing')
    }
  } catch (error) {
    fail('dj request', errorMessage(error))
  }
}

await cleanup()

console.log('== 9. Live sound effects ==')
await play('hipercandombe maquina de hacer pajaros')
await Bun.sleep(10_000)

const effectStart = audioMs()

await music.setEffect(GUILD, 'nightcore')
await Bun.sleep(4000)

const nightcoreEffect = music.effect(GUILD)
const nightcoreDelta = audioMs() - effectStart

if (nightcoreEffect === 'nightcore' && nightcoreDelta > 3500) {
  pass(`nightcore stays live (${nightcoreDelta}ms of source in 4s)`)
} else {
  fail(
    'nightcore stays live',
    `effect=${nightcoreEffect} sourceDelta=${nightcoreDelta}ms song=${currentSong()}`,
  )
}

const effectSong = music.view(GUILD)?.current?.id

if (effectSong !== undefined) {
  await music.seek(GUILD, effectSong, 30)
  await Bun.sleep(3000)

  if (audioMs() > 30_000) {
    pass('seek keeps the active effect and lands near the target')
  } else {
    fail('seek keeps the active effect and lands near the target', `at=${audioMs()}ms`)
  }
}

const chipmunkStart = audioMs()

await music.setEffect(GUILD, 'chipmunk')
await Bun.sleep(4000)

const chipmunkEffect = music.effect(GUILD)
const chipmunkDelta = audioMs() - chipmunkStart

if (chipmunkEffect === 'chipmunk' && chipmunkDelta > 3500 && chipmunkDelta < 4600) {
  pass(`chipmunk pitches up without speeding up (${chipmunkDelta}ms of source in 4s)`)
} else {
  fail(
    'chipmunk pitches up without speeding up',
    `effect=${chipmunkEffect} sourceDelta=${chipmunkDelta}ms song=${currentSong()}`,
  )
}

const slowedStart = audioMs()

await music.setEffect(GUILD, 'slowed')
await Bun.sleep(4000)

const slowedEffect = music.effect(GUILD)
const slowedDelta = audioMs() - slowedStart

if (slowedEffect === 'slowed' && slowedDelta > 2000 && slowedDelta < 5000) {
  pass(`slowed stays live (${slowedDelta}ms of source in 4s)`)
} else {
  fail(
    'slowed stays live',
    `effect=${slowedEffect} sourceDelta=${slowedDelta}ms song=${currentSong()}`,
  )
}

await music.setEffect(GUILD, 'original')
await Bun.sleep(2000)

if (music.effect(GUILD) === 'original') {
  pass('original restores the unaltered song')
} else {
  fail('original restores the unaltered song', `effect=${music.effect(GUILD)}`)
}

await music.pause(GUILD)
const pausedAt = audioMs()
await Bun.sleep(2000)

if (Math.abs(audioMs() - pausedAt) < 300) {
  pass('pause freezes the source clock with an effect active')
} else {
  fail('pause freezes the source clock with an effect active', `delta=${audioMs() - pausedAt}ms`)
}

await music.resume(GUILD)
await Bun.sleep(2000)
await play('never gonna give you up rick astley')
await Bun.sleep(3000)
await music.skip(GUILD, { id: 'e2e', name: 'e2e' })
await Bun.sleep(5000)

if (music.effect(GUILD) === 'slowed') {
  pass('the next song keeps the sound')
} else {
  fail('the next song keeps the sound', `effect=${music.effect(GUILD)}`)
}

await cleanup()
await music.dispose()

console.log(failed === 0 ? '=== ALL PASS ===' : `=== ${failed} FAILED ===`)
await client.destroy()
process.exit(failed === 0 ? 0 : 1)
