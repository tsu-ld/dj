import { expect, test } from 'bun:test'
import { createAudioPlayer } from '@discordjs/voice'
import { captureLog } from '../../../tests/fixtures.ts'
import { framePacing } from '../pacing.ts'

interface FakePlayer {
  _stepPrepare: () => void
  _state: { missedFrames: number }
}

function fakePlayer(): FakePlayer {
  return {
    _stepPrepare: () => {},
    _state: { missedFrames: 0 },
  }
}

test('healthy jitter passes through and a stall drops only its catch-up frames', () => {
  let now = 0
  let calls = 0
  const log = captureLog()
  const pacing = framePacing({ logger: log.logger, now: () => now })
  const player = fakePlayer()

  player._stepPrepare = () => {
    calls++
  }

  pacing.patch(player)
  player._stepPrepare()
  now = 5
  player._stepPrepare()
  now = 25
  player._stepPrepare()
  now = 45
  player._stepPrepare()

  expect(calls).toBe(4)
  expect(pacing.stats().dropped).toBe(0)

  now = 165
  player._stepPrepare()
  now = 166
  player._stepPrepare()
  now = 185
  player._stepPrepare()

  expect(calls).toBe(6)
  expect(pacing.stats().dropped).toBe(1)
  expect(pacing.stats().maxGapMs).toBe(120)
  expect(log.entries('music.pacing_drop')).toHaveLength(1)
})

test('missed frames are counted as underruns, and a second patch does nothing', () => {
  let now = 0
  const pacing = framePacing({ logger: captureLog().logger, now: () => now })
  const player = fakePlayer()
  let calls = 0

  player._stepPrepare = () => {
    calls++
  }

  pacing.patch(player)
  pacing.patch(player)
  player._state.missedFrames = 2
  player._stepPrepare()
  now = 25
  player._stepPrepare()

  expect(calls).toBe(2)
  expect(pacing.stats().underruns).toBe(2)
})

test('the real player method is found on its prototype', () => {
  const pacing = framePacing({ logger: captureLog().logger })
  const player = createAudioPlayer()

  pacing.patch(player)

  expect(Object.getOwnPropertyDescriptor(player, '_stepPrepare')).toBeDefined()
})
