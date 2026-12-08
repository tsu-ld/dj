import type { HallReverb } from './reverb.ts'
import { TAIL_FADE_FRAMES, TAIL_FRAMES } from './timing.ts'

export function renderTail(
  reverb: HallReverb,
  wet: number,
  frame: Float32Array,
  write: () => void,
): void {
  if (wet < 0.001) {
    return
  }

  for (let index = 0; index < TAIL_FRAMES; index++) {
    reverb.process(0, 0, wet, frame)

    const fade =
      index < TAIL_FRAMES - TAIL_FADE_FRAMES ? 1 : (TAIL_FRAMES - index) / TAIL_FADE_FRAMES

    frame[0] = (frame[0] ?? 0) * fade
    frame[1] = (frame[1] ?? 0) * fade
    write()
  }
}
