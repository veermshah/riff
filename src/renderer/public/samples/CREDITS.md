# Sound credits

Riff's recorded instruments come from the free sources below. All of them allow use in commercial products and redistribution, as long as the credit stays with the app where one is asked for.

## Studio instruments (folders named after an instrument, such as `studio-piano/`)

Built by `scripts/studio-samples.mjs` from the sources pinned in `scripts/studio/sources.mjs`. Every recording was cut to start at once, tuned, evened out in level and faded at the end; what else was done to it is in the last column.

| Instrument | Folder | Recordings | By | Licence | Changes |
| --- | --- | --- | --- | --- | --- |
| Studio Piano | `studio-piano/` | [Salamander Grand Piano V3](https://github.com/sfzinstruments/SalamanderGrandPiano) | Alexander Holm | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) | 3 of 16 strengths, microphones lined up, tone |
| Rhodes | `rhodes/` | [jRhodes3d](https://github.com/sfzinstruments/jlearman.jRhodes3d) | Jeff Learman | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 3 of 5 strengths, amplifier colour |
| Studio Kit (all but clap and cowbell) | `kit-studio/` | [DRSKit 2.1](https://drumgizmo.org/wiki/doku.php?id=kits:drskit) | the DrumGizmo team and DRSDrums | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | mixed from its microphones, tone |
| Felt Piano | `felt-piano/` | [Versilian Community Sample Library](https://github.com/sgossner/VCSL), Knight upright | Versilian Studios | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | muffled, key noise added |
| Chamber Strings | `chamber-strings/` | [VS Chamber Orchestra: Community Edition](https://github.com/sgossner/VSCO-2-CE), string sections | Sam Gossner and Simon Dalzell, Versilian Studios | CC0 1.0 | sections layered, levels steadied, looped |
| Studio Bass | `studio-bass/` | [Growlybass](https://github.com/sfzinstruments/karoryfer.growlybass) | Karoryfer Lecolds | CC0 1.0 | compressed, valve colour |
| Indie Guitar, top of the Crunch Guitar | `indie-guitar/`, `crunch-guitar/` | [Black And Green Guitars](https://github.com/sfzinstruments/karoryfer.black-and-green-guitars) | Karoryfer Lecolds and Brian Wood | CC0 1.0 | played through a modelled amplifier |
| Crunch Guitar | `crunch-guitar/` | [Emilyguitar](https://github.com/sfzinstruments/karoryfer.emilyguitar) | D. Smolken, Karoryfer Lecolds | CC0 1.0 | two takes through a modelled amplifier, long notes continued |
| Folk Guitar | `folk-guitar/` | Martin HD-28 from the [Discord SFZ GM Bank](https://github.com/sfzinstruments/Discord-SFZ-GM-Bank) | Jeff Learman | CC0 1.0 | long notes continued; the soft strength is made from the recorded one |
| Garage Kit | `kit-garage/` | [Big Rusty Drums](https://github.com/sfzinstruments/karoryfer.big-rusty-drums) | Karoryfer Lecolds | CC0 1.0 | mixed from its microphones, room compressed |
| Dusty Kit | `kit-lofi/` | [Virtuosity Drums](https://github.com/sfzinstruments/virtuosity_drums), the lo-fi microphone | Versilian Studios, Karoryfer Lecolds and Austin McMahon | CC0 1.0 | made to sound like an old twelve-bit sampler |
| Pop Kit | `kit-pop/` | Big Rusty Drums, with a synthesized kick, tom and gated room | as above | CC0 1.0 | layered |
| Claps and cowbells of these kits | `kit-*/` | Versilian Community Sample Library and Virtuosity Drums | as above | CC0 1.0 | layered |
| Trap Kit | `kit-trap/` | none: every sound is worked out by `scripts/studio/kits.mjs` | | part of Riff | |

## General MIDI instruments (every other folder except `drums/`)

**Fluid (R3) General MIDI SoundFont** by Frank Wen, rendered note by note to MP3 by Benjamin Gleitzman's [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts) project.

- FluidR3_GM was released by Frank Wen under the MIT license.
- The midi-js-soundfonts renders are published under the [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/us/) license.

Riff uses the files unchanged; each folder is named after the General MIDI program it was rendered from. Levels are adjusted at playback time.

## Older drum kits (`drums/`)

From the sample library that ships with [Sonic Pi](https://github.com/sonic-pi-net/sonic-pi/tree/main/etc/samples) by Sam Aaron. Sonic Pi's sample README states that these samples were donated or taken from freesound.org under the [Creative Commons 0](https://creativecommons.org/publicdomain/zero/1.0/) public-domain dedication. Riff converted them to mono WAV, normalised their peaks and faded long tails at 2.5 seconds. The original freesound authors are listed in Sonic Pi's `etc/samples/README.md`.

## Synth sounds

Synth Kit, Synth Bass, Synth Lead, Synth Pad, Synth Pluck, FM Keys, 808 Bass, Pulse Bass, Warm Poly, Glass Bells, Dark Pad and Soft Lead are generated live with Tone.js (MIT) and the browser's own audio, and use no recordings.

## Adding or changing sounds

Edit `src/shared/instruments.ts`, then (all of these need ffmpeg):

- `node scripts/fetch-samples.mjs` downloads the General MIDI instruments and older kits, and measures how loud every recorded instrument is.
- `node scripts/studio-samples.mjs` builds the studio instruments.
- `node scripts/check-samples.mjs` checks their tuning, timing, levels and size.
