# AGENTS.md

dj is a radio host that lives in a Discord server: friends ask for music in their own words, and it plays it and talks between songs like a person running the station. Read [VISION.md](VISION.md) before changing what the bot does or says: its tenets are ordered, the higher one wins when two pull apart, and a change that serves none of them does not belong. The tenets and non-goals are tsu's; propose a change to them, do not make it.

How the code is shaped is your call. Where code you touch falls short of this file, fix it in the same change.

## Commands

- `bun install`, then `bun check`. Bun runs the package's `check` script instead of its built-in type checker: it rewrites files with `bun fmt` and `oxlint --fix`, then type-checks. CI runs `bun check && git diff --exit-code`, so commit what it rewrote.
- `bun test` runs the whole suite in a few seconds without network or Discord; `bun test <path>` runs one file. CI runs it after `bun check`.
- `bun run start`, or `bun run dev` to restart on save, logs into Discord with `DISCORD_TOKEN`, needs FFmpeg and yt-dlp on `PATH`, and with the `LLM_*` and `SPEECH_*` keys set spends on paid APIs (not verified: needs a real bot token). Without a token it exits non-zero with the reason; `src/tests/startup.test.ts` covers that.
- `bun run test:e2e` plays through a real guild with a real bot account, so ask first and stop the bot service before it (not verified: logs into a real account). It reads `~/.config/dj/discord.env`, or the file in `E2E_ENV_FILE`, and needs `E2E_GUILD`, `E2E_VOICE` and `E2E_TEXT`.
- `data/` is untracked and holds what the bot remembers of real servers and people: each server's persona and listening channel, and who asked for what. It is not a fixture to reset.

## Words we use

Name things with these words in code, tests and logs, never after the library behind them, and never `utils`, `helpers`, `misc`, `v2` or `new`:

- **listening channel**: the one text channel where the bot reads every message.
- **router**: the fast classifier that maps a message to a command, a search or the DJ (`chooseRoute`).
- **DJ**: the conversational model that answers and acts through command tools.
- **command spec / bus**: a command's contract (preconditions, authorization, run, confirm) and the single executor every entry point uses.
- **chatter / refusal**: `ui.reply` (silenced to ✅ while in voice) vs `ui.error` (always text).
- **station**: per-server cadence and memory: which slot speaks, which line is long, the recent run.
- **run**: what the room just heard, who asked, and what comes next.
- **angle**: the one idea a line is about (welcome, listener, anniversary, story, news, fact, run).
- **line**: one spoken sentence or two. A **prepared clip** is a line rendered ahead of its song.
- **host**: plays the right line in the gap before a song, never over it.
- **card**: the now-playing or queue message. The **slot** owns the cards of one channel.
- **own pick**: a song the radio chose because nobody asked. The host never credits "the radio".

## What a change keeps true

- `beforeStream` is awaited before the audio URL is returned, so a line never plays over a song. A broken speech, model or fact provider skips the line and keeps the music playing.
- Slow work happens behind the current song: the next download, the next line, the next facts. Audio is streamed, never buffered whole. Every external call has a timeout; retries are bounded and never retry a cancelled request. A stutter is a bug the room hears.
- Untrusted titles, names and headlines reach the DJ's and the host's prompts only inside a `dataBlock`. The persona is the server's own instruction, capped by `MAX_PERSONA_LENGTH`.
- Every command is authorized against the member who asked, before any side effect.
- A prepared clip belongs to one song: a clip whose song or run changed is never played, and disconnect and reset delete it.
- Links pass the host allowlist before the extractor runs; live streams are refused.
- Every map is bounded, by a TTL map or a cap in `src/limits.ts`, which owns every product limit and on-air cadence; the bot's fixed replies live in `src/messages.ts`. Mutations of one server's queue run in order through `keyedQueue`.
- No module-level mutable state. The object that owns a timer, file, child process or cache exposes `dispose` or `flush`, and `src/app.ts` calls it on shutdown.
- `UserError` is safe to show the room. `ProviderError` carries retryable, fatal or quota, and the HTTP status. Anything else is logged and answered with a generic message. Each failure is caught and logged at one layer, never swallowed and never logged and rethrown.
- External JSON is `unknown` until a guard says otherwise. No enums.
- An option, parameter, export or interface that only one caller or only a test uses is dead: remove it.

`bun test` includes `src/tests/architecture.test.ts`, which fails on an import cycle, a missing import, a feature (`commands`, `dj`, `on-air`, `discord`) importing a provider or a layer above it, a provider importing a feature, a technology name in a file path, an environment read outside `src/config.ts`, or a source file over 300 lines. Only `src/app.ts` wires providers to features.

## Tests

When a test is asked for: pure rules (station, angle, script, prompts, queue, text, policy) run without mocks; providers get fake HTTP, a fake extractor binary and fake audio players; handlers get fake messages, channels and interactions from `src/tests/fixtures.ts`. Nothing reaches the network. A fake of a discord.js or engine class is partial and cast to the class, which is why the two type-assertion lint rules are off under `tests/` and on everywhere else.
