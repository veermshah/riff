# Riff

[![A finger plays a few chords, the notes wind onto a cassette, and a printed band grows around them](docs/film-preview.webp)](https://www.veermshah.com/projects/riff/#film)

[Watch the film with sound](https://www.veermshah.com/projects/riff/#film) (0:38).

A free studio for making songs you sing yourself. Describe a vibe ("dusty lo-fi beat at 84 bpm with jazzy keys") and an AI writes a whole song: verses, choruses, drums, bass, chords. Then keep talking to reshape it, or change the notes by hand. Write the lyrics, record your voice, tune it, mix it, and pack it up for Spotify and YouTube.

You can start in other ways too: from your own notes, by playing chords on your laptop's keyboard and having a band built around them, from a demo you can remix, or from a blank page. Songs save themselves as you work.

**Try it in your browser: https://riff-studio-one.vercel.app**

## Get the desktop app

The [website](https://riff-studio-one.vercel.app) offers the right download at the bottom of its first page, once there is a release, and [all the files](https://github.com/veermshah/riff/releases/latest) are on GitHub. It is free, for macOS 13 or newer, Windows and Linux.

Riff isn't signed, because certificates cost money every year, so your computer warns you the first time you open it:

- **Mac:** drag Riff into Applications and open it. Click **Done** on the warning, then open **System Settings > Privacy & Security** and click **Open Anyway**.
- **Windows:** in the blue box, click **More info**, then **Run anyway**.
- **Linux:** `sudo apt install ./Riff-linux-x64.deb`, or allow the AppImage to run as a program and open it.

Each release has a `SHA256SUMS.txt`, so you can check that your download is the real file. Riff keeps itself up to date: it fetches a new version from GitHub in the background, checks that it is byte for byte the file that was released, and puts it in when you close the app. Your songs stay where they are. On a Mac, macOS may ask again for the microphone or your keychain after an update, because Riff has no paid certificate. The Debian package tells you about new versions instead. You can turn updates off in the menu. Double-clicking a `.riff` file opens it in Riff.

### What works where

| | Website | Desktop app |
|---|---|---|
| Write, arrange, record, tune, mix, export, release kits | Yes | Yes |
| Computer voices that sing your melody first | Yes | Yes |
| AI writing with an Anthropic API key | Yes | Yes |
| AI writing with your ChatGPT plan | | Yes |
| Your Claude app or Codex writing into the open song | | Yes |
| AI backing music (ACE-Step) | | Yes |
| Uploading to YouTube | | Yes |
| Where songs and recordings live | In that browser | In the app's own folder |

Riff itself costs nothing and has no paid parts. An Anthropic API key is billed by Anthropic for what you use, and ChatGPT follows the limits of your own plan. Everything except AI writing and AI feedback works without either.

## Write

**The AI.** Riff can write with the ChatGPT plan you already have: choose **Continue with ChatGPT** in the desktop app. Anthropic doesn't let other apps offer a Claude login, so Riff has a connector instead: turn it on in Settings, and your own Claude app, Claude Code or Codex can write into the open song. You can undo everything it does, and it can't change parts you played. An Anthropic API key works everywhere, including the website.

**Notebook.** Keep thoughts, lines and voice memos, or import text, Markdown and Word files. Pick some notes and Riff plans a song from them, with your own words marked as yours. Hum an idea and it becomes a melody in your song's key.

**A song with a feel.** Say what you want in your own words, including "something like" an artist or a song you love. Riff looks up their songs on the web first (tempo, key, chords, form, how they are played), shows you what it found and where, and writes a new song that way: never someone else's melody or words, and no names in the result. New songs come in already mixed, with every instrument's level set by measuring it.

**Real instruments.** 101 of them. The best 19 are recorded like a studio would, with several strengths and takes of each note, so playing harder sounds harder and not only louder: a grand and a felt piano, Rhodes, clean, driven and steel-string guitars, electric bass, strings, four recorded drum kits and a trap kit, and an 808 that slides.

**Change anything.** Every note can be moved, stretched, rolled or made louder. Ask for one instrument to be busier, simpler or different and flip between its versions. In **Mix**, make a part looser or tighter, ahead of the beat or behind it, softer or harder, and give it grit, old tape, width, or a step back under the kick.

**Lyrics.** Write a line or a verse and ask for the rest. Riff knows how many lines and syllables each section has room for, so the words fit the music. With **Keep my lines exactly** on (the default) it checks that your lines come back word for word. Nothing changes until you accept the draft.

## Sing

**Recording.** Record the whole song or punch in on one part, loop to stack takes, and join the best bits of each. **Audio setup** picks your microphone and measures its delay once, so takes land on the beat. Riff always keeps the clean original, and saves it while you sing.

**The words, in time.** While you practise or record, each word lights up when you should sing it, and a strip shows how long and how high.

**A voice to learn from.** Riff can sing your lyrics on your melody so you can learn the tune first. Pick Aria, Leo or Robo. The voices are a one-time 93 MB download that runs on your own computer, with no account. They are credited as AI vocals (Kokoro).

**Autotune.** Riff tunes your singing note by note and keeps your vibrato and slides. Choose Natural, Pop, Tight or Hard tune, and pull to your melody, the song's key or notes you pick. Open any take on a piano grid to move, split or join single notes, and compare it with the original at the same loudness. You can hear yourself tuned while you record; the recording itself stays clean. Add up to four doubles and harmonies made from your own voice, not by AI.

## Backing music by AI

In the desktop app, an AI band can play your song in any style you describe, so you can sing over it. The music is made by [ACE-Step 1.5](https://github.com/ace-step/ACE-Step-1.5), a free model that runs on your own computer, and Riff walks you through setting it up. It wants a graphics card with at least 4 GB of memory, or a Mac with an Apple chip, and more than 10 GB of disk. Riff lines the music up with your beat, keeps several versions, and can make one section again.

If your computer can't run it, there is a small free online demo run by a volunteer, or you can import any track. Riff notes which parts AI made, because stores ask.

## Mix and export

The **Mix** tab gives every track a fader, pan, meter, tone, compression, reverb, echo and color, and **Balance the instruments** sets their levels by listening to each one. Voices get presets, a noise gate and a de-esser. Riff masters your song to −14 LUFS with peaks under −1 dBTP, the level Spotify plays at, and lets you hear it first. Compare it, equally loud, with any song you like. Export WAV, FLAC, MP3, stems or MIDI, or start a song from a MIDI file.

**Feedback** measures pitch, timing, voice level, loudness and song shape, and an AI turns that into a short list of what to fix, many with one click. It reads measurements and does not hear the song.

## Release

The **Release** tab takes a finished song to Spotify, YouTube and SoundCloud without paying. It collects the details stores ask for, checks the song against your distributor's rules, and makes a cover. Spotify only takes music through distributors, so for RouteNote Free or SoundOn Lite Riff packs the sound, the cover and a details sheet with every answer ready to copy, and you upload it on their site. The desktop app can put a cover video on your YouTube channel as private, using a free Google client you set up once. Legal names stay on your computer, and only go into the sheet you save.

## An account, if you want one

Riff works without an account. A free one keeps your songs, lyrics, release details and notebook the same on all your computers, and if you change a song in two places it keeps both versions. Recordings, covers, legal names, keys and sign-ins stay on the computer they were made on. Synced songs are private to your account but not end-to-end encrypted, so whoever runs the server could read them. You can download everything at any time. Deleting the account clears its songs and notes at once; the email and password stay until whoever runs the server removes them.

To move a song with its recordings, use **Export > Save project file**.

## Play with your keyboard

Press **Keys** (or `` ` ``), play a few chords on the home row, and hit **Build the band around this**. The AI writes drums, bass and more to fit what you played, and never touches your part.

| Keys | Chord mode (default) | Note mode |
|---|---|---|
| `A S D F G H J K` | Chords I–VII in the song's key, then I up an octave | White keys C D E F G A B C… |
| `W E T Y U O P` | | Black keys |
| `Z` / `X` | Octave down / up | Octave down / up |

`C` switches chord/note mode, `R` records (starts the loop if stopped), and notes snap to the 16th grid. On a drum track the home row plays kick, snare, clap, hat, open hat, tom and rim. Anything you record is **locked** (the padlock turns yellow): the AI has to return it unchanged on every edit, and the app enforces that after each reply. You can lock or unlock any track by hand.

Other shortcuts:

- `Space`: play / stop
- `R` on the Record tab: start / stop recording
- `Ctrl/⌘+Z`, `Ctrl/⌘+Shift+Z`: undo / redo
- `Ctrl/⌘+O`, `Ctrl/⌘+S` in the desktop app: open a project file, save one
- Piano roll: click to add a note (drag to set its length), click a note to delete it

## Run it

Needs [Node](https://nodejs.org) 22.12 or newer.

```bash
npm install
npm run dev          # the desktop app, reloading as you change it
npm run dev:web      # the website
npm test             # unit tests
npm run typecheck
npm run pack         # a packed desktop app to try, in release/
npm run dist         # installers for the system you are on, in release/
```

To release a version, raise it in `package.json` and merge. `.github/workflows/release.yml` builds all three systems, opens the app on each and plays a song, and publishes the release if that worked. Installed copies then update themselves; `scripts/try-update.mjs` tries that out from an old version to a new one.

After adding or updating a dependency, run `npm run notices`: it rewrites the list of licences that ships with the app, and stops at any it doesn't know.

## How it works

```
page (React)                              main process, or the page itself on the web
────────────                              ─────────────────────────────────────────
what you ask + the song  ──▶ aiJobs ──▶ ChatGPT or Claude, answering in a fixed JSON form
        ▲                                         │
        └────── a song that is safe to use ◀──────┘  cleaned, clamped, your locked parts put back
Tone.js plays the song; you edit it; every change can be undone
```

- **The song** (`src/shared/project.ts`): sections, the order they play in, parts made of notes on a 16th-note grid, and lanes of recorded takes. Files from older versions still open.
- **`src/shared/`** is plain TypeScript used by both sides and by the tests: writing (`songwriter.ts`, `lyrics.ts`, `planner.ts`), voice (`vocals/`: pitch tracking, tuning, the guide voices), sound (`dsp/`: compressor, limiter, reverb, loudness) and release (`kit.ts`, `readiness.ts`).
- **The page** (`src/renderer/`): playback and export share one mixer (`lib/board.ts`), so what you export is what you heard. Heavy work runs in workers. Recordings are kept in IndexedDB as 32-bit audio.
- **The desktop app** (`src/main/`) holds everything the page isn't trusted with: keys and sign-ins (encrypted with the system's keychain when there is one), ACE-Step, YouTube, the connector and the account.
- **The website** is the same page with no server of its own (`vite.web.config.ts`, `vercel.json`). An API key stays in your browser and goes straight to `api.anthropic.com`. Accounts are stored in a Postgres database where each person can only reach their own rows (`db/`).
- **Packaging** (`electron-builder.yml`): everything is bundled, so the app ships no `node_modules`; `scripts/check-package.mjs` looks inside every package. The icon is drawn by `scripts/icons.mjs`.

On the desktop, the `ANTHROPIC_API_KEY` environment variable works as well as a key saved in Settings.

## Licences and credits

Riff is under the [MIT licence](LICENSE). It includes other people's work, all listed with its licences in [third-party-notices.txt](src/renderer/public/third-party-notices.txt). Riff claims nothing in the songs you make.

The studio instruments are built from recordings by Alexander Holm, Jeff Learman, the DrumGizmo team, Versilian Studios, Karoryfer Lecolds and others, all CC0 or CC BY. The other sampled instruments are the FluidR3 General MIDI SoundFont by Frank Wen (MIT), as rendered by [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts) (CC BY 3.0). The older drum kits are samples from [Sonic Pi](https://github.com/sonic-pi-net/sonic-pi) (CC0). All of them allow commercial use and redistribution, with credit where it is asked for; details are in `src/renderer/public/samples/CREDITS.md`. To add instruments, edit `src/shared/instruments.ts` and run `node scripts/fetch-samples.mjs`, or `node scripts/studio-samples.mjs` for the studio ones (both need ffmpeg).
