import type { DrumSound } from './song'
import { SAMPLE_GAIN_DB } from './sampleLevels'

// Every instrument Riff can play. The six original synths keep their ids
// (drums, bass, lead, pad, pluck, keys) so saved songs sound the same; the rest
// play recorded samples that live in src/renderer/public/samples (see
// scripts/fetch-samples.mjs and src/renderer/public/samples/CREDITS.md). The
// studio instruments are the ones to reach for in a finished song: recorded at
// several strengths, or built from the ground up in voices.ts.

export const CATEGORIES = [
  'Drums', 'Bass', 'Keys', 'Organ', 'Mallets', 'Guitar', 'Strings', 'Brass', 'Woodwinds', 'Voices', 'Synths', 'World'
] as const
export type Category = (typeof CATEGORIES)[number]

/** drums: notes are drum sound names. bass: one note at a time. melodic: anything. */
export type Role = 'drums' | 'bass' | 'melodic'

interface Base<I extends string> {
  id: I
  label: string
  category: Category
  role: Role
  /** General MIDI program (0-based) used for MIDI export. */
  gm: number
  /** Comfortable register as MIDI note numbers: shown in the piano roll and told to the composer. */
  home: readonly [number, number]
  /** What it is good for, in a few plain words. */
  about?: string
  /** One of the studio instruments, which are listed first. */
  studio?: boolean
}

export interface SynthDef<I extends string = string> extends Base<I> { kind: 'synth' }

export interface SampledDef<I extends string = string> extends Base<I> {
  kind: 'sampled'
  /** Folder under /samples, named after the General MIDI program it was rendered from. */
  sample: string
  /** Lowest and highest recorded notes (every 3rd semitone in between is recorded). */
  lo: number
  hi: number
  /** Seconds a note rings on after it is let go. */
  release: number
}

export interface KitDef<I extends string = string> extends Base<I> {
  kind: 'kit'
  /** Sample file (under /samples/drums) for each drum sound, or null for the synthesized kit. */
  sounds: Readonly<Record<DrumSound, string>> | null
}

/**
 * An instrument recorded at several strengths: played softly it sounds softer,
 * not only quieter. Its files are in a folder named after its id.
 */
export interface LayeredDef<I extends string = string> extends Base<I> {
  kind: 'layered'
  /** The recorded notes; every other note is played from the nearest one. */
  notes: readonly number[]
  /** How many strengths each note was recorded at (see strengthOf). */
  layers: number
  /** Recordings of the same note at the same strength, taken in turn so repeats don't sound like a machine. */
  takes: number
  /** Seconds a note rings on after it is let go. */
  release: number
  /** The stretch of each recording, in seconds, that goes round and round while a note is held. */
  loop?: readonly [number, number]
}

/** A drum kit recorded (or made) at several strengths and several times over, in a folder named after its id. */
export interface HitsDef<I extends string = string> extends Base<I> {
  kind: 'hits'
  /** For each drum sound, how many takes there are at each strength, softest first. */
  hits: Readonly<Record<DrumSound, readonly number[]>>
}

export type InstrumentDef<I extends string = string> = SynthDef<I> | SampledDef<I> | KitDef<I> | LayeredDef<I> | HitsDef<I>

/** The 128 General MIDI program names, in program order (as the sample folders are named). */
export const GM_NAMES = [
  'acoustic_grand_piano', 'bright_acoustic_piano', 'electric_grand_piano', 'honkytonk_piano', 'electric_piano_1',
  'electric_piano_2', 'harpsichord', 'clavinet', 'celesta', 'glockenspiel', 'music_box', 'vibraphone', 'marimba',
  'xylophone', 'tubular_bells', 'dulcimer', 'drawbar_organ', 'percussive_organ', 'rock_organ', 'church_organ',
  'reed_organ', 'accordion', 'harmonica', 'tango_accordion', 'acoustic_guitar_nylon', 'acoustic_guitar_steel',
  'electric_guitar_jazz', 'electric_guitar_clean', 'electric_guitar_muted', 'overdriven_guitar', 'distortion_guitar',
  'guitar_harmonics', 'acoustic_bass', 'electric_bass_finger', 'electric_bass_pick', 'fretless_bass', 'slap_bass_1',
  'slap_bass_2', 'synth_bass_1', 'synth_bass_2', 'violin', 'viola', 'cello', 'contrabass', 'tremolo_strings',
  'pizzicato_strings', 'orchestral_harp', 'timpani', 'string_ensemble_1', 'string_ensemble_2', 'synth_strings_1',
  'synth_strings_2', 'choir_aahs', 'voice_oohs', 'synth_choir', 'orchestra_hit', 'trumpet', 'trombone', 'tuba',
  'muted_trumpet', 'french_horn', 'brass_section', 'synth_brass_1', 'synth_brass_2', 'soprano_sax', 'alto_sax',
  'tenor_sax', 'baritone_sax', 'oboe', 'english_horn', 'bassoon', 'clarinet', 'piccolo', 'flute', 'recorder',
  'pan_flute', 'blown_bottle', 'shakuhachi', 'whistle', 'ocarina', 'lead_1_square', 'lead_2_sawtooth',
  'lead_3_calliope', 'lead_4_chiff', 'lead_5_charang', 'lead_6_voice', 'lead_7_fifths', 'lead_8_bass__lead',
  'pad_1_new_age', 'pad_2_warm', 'pad_3_polysynth', 'pad_4_choir', 'pad_5_bowed', 'pad_6_metallic', 'pad_7_halo',
  'pad_8_sweep', 'fx_1_rain', 'fx_2_soundtrack', 'fx_3_crystal', 'fx_4_atmosphere', 'fx_5_brightness', 'fx_6_goblins',
  'fx_7_echoes', 'fx_8_scifi', 'sitar', 'banjo', 'shamisen', 'koto', 'kalimba', 'bagpipe', 'fiddle', 'shanai',
  'tinkle_bell', 'agogo', 'steel_drums', 'woodblock', 'taiko_drum', 'melodic_tom', 'synth_drum', 'reverse_cymbal',
  'guitar_fret_noise', 'breath_noise', 'seashore', 'bird_tweet', 'telephone_ring', 'helicopter', 'applause', 'gunshot'
] as const
type GmName = (typeof GM_NAMES)[number]

// MIDI note numbers for readability.
const C1 = 24, C2 = 36, C3 = 48, C4 = 60, C5 = 72, C6 = 84, C7 = 96, C8 = 108
const E1 = 28, E2 = 40, G2 = 43, G3 = 55, A5 = 81, G5 = 79, A2 = 45, E5 = 76

const synth = <const I extends string>(id: I, label: string, category: Category, role: Role, gm: number, home: [number, number], about: string): SynthDef<I> =>
  ({ kind: 'synth', id, label, category, role, gm, home, about })

const sampled = <const I extends string>(
  id: I, label: string, category: Category, sample: GmName, lo: number, hi: number, home: [number, number],
  opts: { release?: number; about: string }
): SampledDef<I> => ({
  kind: 'sampled', id, label, category, role: category === 'Bass' ? 'bass' : 'melodic',
  gm: GM_NAMES.indexOf(sample), sample, lo, hi, home, release: opts.release ?? 0.6, about: opts.about
})

const kit = <const I extends string>(id: I, label: string, about: string, sounds: Record<DrumSound, string> | null): KitDef<I> =>
  ({ kind: 'kit', id, label, category: 'Drums', role: 'drums', gm: 0, home: [0, 0], sounds, about })

const layered = <const I extends string>(
  id: I, label: string, category: Category, gm: GmName, home: [number, number], about: string,
  recorded: Pick<LayeredDef, 'notes' | 'layers' | 'release' | 'loop'> & { takes?: number }
): LayeredDef<I> => ({
  kind: 'layered', id, label, category, role: category === 'Bass' ? 'bass' : 'melodic',
  gm: GM_NAMES.indexOf(gm), home, about, studio: true, takes: 1, ...recorded
})

const hits = <const I extends string>(id: I, label: string, about: string, takes: HitsDef['hits']): HitsDef<I> =>
  ({ kind: 'hits', id, label, category: 'Drums', role: 'drums', gm: 0, home: [0, 0], about, studio: true, hits: takes })

const studioSynth = <const I extends string>(...def: Parameters<typeof synth<I>>): SynthDef<I> => ({ ...synth(...def), studio: true })

/** Notes from `lo` to `hi`, a few semitones apart. */
const every = (semitones: number, lo: number, hi: number) => Array.from({ length: Math.floor((hi - lo) / semitones) + 1 }, (_, i) => lo + i * semitones)

export const CATALOG = [
  // Drums
  kit('drums', 'Synth Kit', 'plain electronic beats and sketches', null),
  kit('kit-acoustic', 'Acoustic Kit', 'simple all-round real drums', {
    kick: 'drum_bass_hard', snare: 'drum_snare_hard', clap: 'perc_snap', hat: 'drum_cymbal_closed', openhat: 'drum_cymbal_open',
    tom: 'drum_tom_mid_hard', rim: 'elec_wood', crash: 'drum_splash_hard', ride: 'ride_tri', cowbell: 'drum_cowbell'
  }),
  kit('kit-jazz', 'Jazz Kit', 'soft swing, brushes feel, small bands', {
    kick: 'bd_jazz', snare: 'drum_snare_soft', clap: 'perc_snap2', hat: 'drum_cymbal_pedal', openhat: 'drum_cymbal_open',
    tom: 'drum_tom_lo_hard', rim: 'elec_wood', crash: 'drum_cymbal_hard', ride: 'ride_via', cowbell: 'drum_cowbell'
  }),
  kit('kit-boombap', 'Boom Bap Kit', 'dusty nineties hip-hop beats', {
    kick: 'bd_boom', snare: 'sn_dolf', clap: 'perc_snap2', hat: 'hat_zild', openhat: 'hat_gump',
    tom: 'drum_tom_lo_hard', rim: 'elec_wood', crash: 'drum_splash_hard', ride: 'ride_tri', cowbell: 'drum_cowbell'
  }),
  kit('kit-808', '808 Kit', 'classic eighties drum machine', {
    kick: 'bd_808', snare: 'sn_dub', clap: 'perc_snap', hat: 'hat_tap', openhat: 'hat_cats',
    tom: 'elec_fuzz_tom', rim: 'elec_wood', crash: 'drum_cymbal_hard', ride: 'ride_via', cowbell: 'elec_bell'
  }),
  kit('kit-house', 'House Kit', 'four-on-the-floor dance beats', {
    kick: 'bd_haus', snare: 'sn_generic', clap: 'perc_snap', hat: 'hat_psych', openhat: 'hat_noiz',
    tom: 'drum_tom_mid_hard', rim: 'elec_tick', crash: 'drum_splash_hard', ride: 'ride_tri', cowbell: 'drum_cowbell'
  }),
  kit('kit-electro', 'Electro Kit', 'robotic, clicky electronic beats', {
    kick: 'elec_hollow_kick', snare: 'elec_hi_snare', clap: 'perc_snap2', hat: 'hat_raw', openhat: 'elec_cymbal',
    tom: 'elec_fuzz_tom', rim: 'elec_tick', crash: 'drum_cymbal_hard', ride: 'ride_via', cowbell: 'elec_bell'
  }),
  hits('kit-studio', 'Studio Kit', 'dry, close, real drums for most songs', {
    kick: [2, 2, 2], snare: [2, 3, 3], clap: [2], hat: [3, 3, 3], openhat: [2, 2], tom: [1, 1], rim: [1, 1], crash: [1, 1], ride: [2, 2], cowbell: [1, 1]
  }),
  hits('kit-garage', 'Garage Kit', 'rough, roomy drums for indie and rock', {
    kick: [2, 2, 2], snare: [2, 3, 3], clap: [2], hat: [3, 3, 3], openhat: [2, 2], tom: [1, 1], rim: [1, 1], crash: [1, 1], ride: [2, 2], cowbell: [1, 1]
  }),
  hits('kit-trap', 'Trap Kit', 'deep, crisp, modern hip-hop and trap', {
    kick: [1, 1], snare: [2, 2], clap: [2, 2], hat: [3, 3], openhat: [2], tom: [1], rim: [1, 1], crash: [1], ride: [1, 1], cowbell: [1, 1]
  }),
  hits('kit-lofi', 'Dusty Kit', 'soft, dull drums for lo-fi beats', {
    kick: [2, 2], snare: [2, 2, 2], clap: [2], hat: [3, 3, 3], openhat: [2, 2], tom: [1, 1], rim: [1, 1], crash: [1], ride: [2, 2], cowbell: [1, 1]
  }),
  hits('kit-pop', 'Pop Kit', 'big, punchy modern and eighties pop', {
    kick: [1, 2], snare: [2, 2, 2], clap: [2, 2], hat: [3, 3], openhat: [2], tom: [1, 1], rim: [1, 1], crash: [1], ride: [1, 1], cowbell: [1, 1]
  }),

  // Bass
  synth('bass', 'Synth Bass', 'Bass', 'bass', 38, [E1, E2 + 12], 'buzzy synth bass for dance and electronic'),
  sampled('upright-bass', 'Upright Bass', 'Bass', 'acoustic_bass', C1, C4, [E1, G3], { release: 0.3, about: 'jazz, folk and acoustic songs' }),
  sampled('finger-bass', 'Finger Bass', 'Bass', 'electric_bass_finger', C1, C4, [E1, G3], { release: 0.2, about: 'round everyday electric bass' }),
  sampled('pick-bass', 'Pick Bass', 'Bass', 'electric_bass_pick', C1, C4, [E1, G3], { release: 0.2, about: 'punchy rock and punk bass' }),
  sampled('fretless-bass', 'Fretless Bass', 'Bass', 'fretless_bass', C1, C4, [E1, G3], { release: 0.3, about: 'smooth, singing, sliding bass lines' }),
  sampled('slap-bass', 'Slap Bass', 'Bass', 'slap_bass_1', C1, C4, [E1, G3], { release: 0.2, about: 'funk and disco grooves' }),
  sampled('analog-bass', 'Analog Bass', 'Bass', 'synth_bass_1', C1, C4, [E1, G3], { release: 0.2, about: 'fat vintage synth bass' }),
  sampled('rubber-bass', 'Rubber Bass', 'Bass', 'synth_bass_2', C1, C4, [E1, G3], { release: 0.2, about: 'bouncy synth bass for dance and pop' }),
  studioSynth('sub-808', '808 Bass', 'Bass', 'bass', 39, [E1, A2], 'deep hip-hop bass; touching notes slide'),
  layered('studio-bass', 'Studio Bass', 'Bass', 'electric_bass_finger', [E1, G3], 'real electric bass for most songs', {
    notes: [25, 28, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57, 60], layers: 3, takes: 2, release: 0.12
  }),
  studioSynth('pulse-bass', 'Pulse Bass', 'Bass', 'bass', 38, [E1, G3], 'tight eighties synth bass'),

  // Keys
  sampled('piano', 'Grand Piano', 'Keys', 'acoustic_grand_piano', C1, C7, [C3, C5], { release: 1, about: 'plain grand piano for any song' }),
  sampled('bright-piano', 'Bright Piano', 'Keys', 'bright_acoustic_piano', C1, C7, [C3, C5], { release: 1, about: 'cutting piano for pop and rock' }),
  sampled('epiano', 'Electric Piano', 'Keys', 'electric_piano_1', C2, C7, [C3, C5], { release: 0.8, about: 'mellow soul and ballad chords' }),
  sampled('fm-epiano', 'FM Electric Piano', 'Keys', 'electric_piano_2', C2, C7, [C3, C5], { release: 0.8, about: 'glassy eighties ballad chords' }),
  sampled('honkytonk', 'Honky-tonk Piano', 'Keys', 'honkytonk_piano', C2, C7, [C3, C5], { release: 0.8, about: 'out-of-tune saloon piano' }),
  sampled('harpsichord', 'Harpsichord', 'Keys', 'harpsichord', C2, C7, [C3, C5], { release: 0.4, about: 'baroque, quirky plucked keys' }),
  sampled('clavinet', 'Clavinet', 'Keys', 'clavinet', C2, C7, [C3, C5], { release: 0.2, about: 'funky, choppy rhythm keys' }),
  synth('keys', 'FM Keys', 'Keys', 'melodic', 4, [C3, C5], 'bright electric keys for sketches'),
  layered('studio-piano', 'Studio Piano', 'Keys', 'acoustic_grand_piano', [G2, G5], 'rich grand piano for ballads and pop', { notes: every(4, C1, C7), layers: 3, release: 0.7 }),
  layered('felt-piano', 'Felt Piano', 'Keys', 'acoustic_grand_piano', [C3, E5], 'close, hushed piano for intimate songs', { notes: every(4, C2, C7), layers: 2, release: 0.6 }),
  layered('rhodes', 'Rhodes', 'Keys', 'electric_piano_1', [C3, E5], 'warm electric piano: soul, R&B, lo-fi', {
    notes: [29, 35, 40, 45, 50, 55, 59, 62, 65, 71, 76, 81, 86, 91, 96], layers: 3, release: 0.5
  }),

  // Organ
  sampled('organ', 'Drawbar Organ', 'Organ', 'drawbar_organ', C2, C7, [C3, C5], { release: 0.15, about: 'warm chords for soul and gospel' }),
  sampled('rock-organ', 'Rock Organ', 'Organ', 'rock_organ', C2, C7, [C3, C5], { release: 0.15, about: 'gritty organ for rock' }),
  sampled('church-organ', 'Church Organ', 'Organ', 'church_organ', C1, C7, [C3, C5], { release: 0.6, about: 'grand, solemn and huge' }),
  sampled('accordion', 'Accordion', 'Organ', 'accordion', C3, C7, [C3 + 5, C5 + 5], { release: 0.2, about: 'folk, French and Latin tunes' }),

  // Mallets & bells
  sampled('vibraphone', 'Vibraphone', 'Mallets', 'vibraphone', C3, C7, [C4, C6], { release: 1.2, about: 'cool, shimmering jazz melodies' }),
  sampled('marimba', 'Marimba', 'Mallets', 'marimba', C3, C7, [C4, C6], { release: 0.6, about: 'soft wooden patterns and pop hooks' }),
  sampled('xylophone', 'Xylophone', 'Mallets', 'xylophone', C4, C8, [C5, C7], { release: 0.5, about: 'bright, dry, playful accents' }),
  sampled('glockenspiel', 'Glockenspiel', 'Mallets', 'glockenspiel', C5, C8, [C5, C7], { release: 1.2, about: 'sparkling high melodies' }),
  sampled('music-box', 'Music Box', 'Mallets', 'music_box', C4, C8, [C5, C7], { release: 1.2, about: 'delicate lullabies and intros' }),
  sampled('celesta', 'Celesta', 'Mallets', 'celesta', C4, C8, [C5, C7], { release: 1, about: 'magical, gentle high notes' }),
  sampled('kalimba', 'Kalimba', 'Mallets', 'kalimba', C3, C7, [C4, C6], { release: 0.8, about: 'cosy thumb piano patterns' }),
  sampled('steel-drums', 'Steel Drums', 'Mallets', 'steel_drums', C3, C7, [C4, C6], { release: 0.8, about: 'sunny island melodies' }),
  sampled('tubular-bells', 'Tubular Bells', 'Mallets', 'tubular_bells', C3, C6, [C4, C5 + 7], { release: 2, about: 'big church bell accents' }),

  // Guitar
  sampled('nylon-guitar', 'Nylon Guitar', 'Guitar', 'acoustic_guitar_nylon', C2, C6, [E2, E5], { release: 0.8, about: 'soft fingerpicking, Latin and bossa' }),
  sampled('steel-guitar', 'Acoustic Guitar', 'Guitar', 'acoustic_guitar_steel', C2, C6, [E2, E5], { release: 0.8, about: 'strummed and picked acoustic parts' }),
  sampled('jazz-guitar', 'Jazz Guitar', 'Guitar', 'electric_guitar_jazz', C2, C6, [E2, E5], { release: 0.6, about: 'mellow jazz chords and solos' }),
  sampled('clean-guitar', 'Clean Electric Guitar', 'Guitar', 'electric_guitar_clean', C2, C6, [E2, E5], { release: 0.6, about: 'clean electric chords and riffs' }),
  sampled('muted-guitar', 'Muted Guitar', 'Guitar', 'electric_guitar_muted', C2, C6, [E2, E5], { release: 0.15, about: 'tight palm-muted rhythm parts' }),
  sampled('overdrive-guitar', 'Overdrive Guitar', 'Guitar', 'overdriven_guitar', C2, C6, [E2, E5], { release: 0.3, about: 'bluesy leads and rock chords' }),
  sampled('distortion-guitar', 'Distortion Guitar', 'Guitar', 'distortion_guitar', C2, C6, [E2, E5], { release: 0.3, about: 'heavy rock riffs and power chords' }),
  layered('indie-guitar', 'Indie Guitar', 'Guitar', 'electric_guitar_clean', [E2, E5], 'clean, lightly gritty electric; riffs and picking', { notes: every(3, E2, E5 + 9), layers: 2, takes: 2, release: 0.35 }),
  layered('crunch-guitar', 'Crunch Guitar', 'Guitar', 'overdriven_guitar', [E2, E5], 'driven electric for rock choruses and riffs', { notes: every(3, E2 - 3, E5 + 6), layers: 2, release: 0.25 }),
  layered('folk-guitar', 'Folk Guitar', 'Guitar', 'acoustic_guitar_steel', [E2, E5], 'steel-string acoustic; picking and storytelling songs', {
    notes: [40, 43, 46, 49, 52, 55, 58, 61, 64, 68, 71, 74, 77, 80, 83], layers: 2, release: 0.45
  }),

  // Strings
  sampled('violin', 'Violin', 'Strings', 'violin', C3, C7, [G3, A5], { release: 0.4, about: 'expressive solo melodies' }),
  sampled('viola', 'Viola', 'Strings', 'viola', C3, C6, [C3 + 7, C5 + 7], { release: 0.4, about: 'darker solo string melodies' }),
  sampled('cello', 'Cello', 'Strings', 'cello', C2, C6, [C2, C4 + 7], { release: 0.5, about: 'deep, moving solo lines' }),
  sampled('strings', 'String Section', 'Strings', 'string_ensemble_1', C2, C7, [C3, C5 + 7], { release: 0.8, about: 'full orchestra chords and swells' }),
  sampled('slow-strings', 'Slow Strings', 'Strings', 'string_ensemble_2', C2, C7, [C3, C5 + 7], { release: 1, about: 'gentle string beds under ballads' }),
  sampled('tremolo-strings', 'Tremolo Strings', 'Strings', 'tremolo_strings', C2, C7, [C3, C5 + 7], { release: 0.5, about: 'tense, trembling suspense' }),
  sampled('pizzicato', 'Pizzicato Strings', 'Strings', 'pizzicato_strings', C2, C6, [C3, C5 + 7], { release: 0.3, about: 'light plucked string patterns' }),
  sampled('harp', 'Harp', 'Strings', 'orchestral_harp', C2, C7, [C3, C6], { release: 1.2, about: 'rippling arpeggios and glides' }),
  sampled('synth-strings', 'Synth Strings', 'Strings', 'synth_strings_1', C2, C7, [C3, C5 + 7], { release: 0.8, about: 'eighties synth string chords' }),
  layered('chamber-strings', 'Chamber Strings', 'Strings', 'string_ensemble_1', [C3, G5], 'small, warm string group for held chords', { notes: every(4, C2, C6 + 4), layers: 2, release: 0.7, loop: [1.2, 4.2] }),

  // Brass
  sampled('trumpet', 'Trumpet', 'Brass', 'trumpet', C3, C6, [C4 - 6, C6 - 2], { release: 0.25, about: 'bold, bright melodies' }),
  sampled('muted-trumpet', 'Muted Trumpet', 'Brass', 'muted_trumpet', C3, C6, [C4 - 6, C6 - 2], { release: 0.25, about: 'smoky late-night jazz lines' }),
  sampled('trombone', 'Trombone', 'Brass', 'trombone', C2, C5, [E2, C5 - 2], { release: 0.3, about: 'broad, low brass lines' }),
  sampled('french-horn', 'French Horn', 'Brass', 'french_horn', C2, C5, [C3 - 2, C5], { release: 0.4, about: 'noble, warm film melodies' }),
  sampled('tuba', 'Tuba', 'Brass', 'tuba', C1, C4, [C2 - 6, C3 + 5], { release: 0.3, about: 'deep marching bass notes' }),
  sampled('brass', 'Brass Section', 'Brass', 'brass_section', C2, C6, [C3, C5 + 5], { release: 0.3, about: 'punchy stabs for soul and funk' }),
  sampled('synth-brass', 'Synth Brass', 'Brass', 'synth_brass_1', C2, C6, [C3, C5 + 5], { release: 0.3, about: 'big eighties synth stabs' }),

  // Woodwinds
  sampled('flute', 'Flute', 'Woodwinds', 'flute', C4, C7, [C4, C6 + 7], { release: 0.25, about: 'airy, light melodies' }),
  sampled('clarinet', 'Clarinet', 'Woodwinds', 'clarinet', C3, C6, [E2 + 12, C6 - 2], { release: 0.25, about: 'smooth, woody melodies' }),
  sampled('oboe', 'Oboe', 'Woodwinds', 'oboe', C3, C6, [C4 - 2, C6 - 5], { release: 0.25, about: 'plaintive, reedy solo lines' }),
  sampled('bassoon', 'Bassoon', 'Woodwinds', 'bassoon', C2, C5, [C2 - 2, C4 + 7], { release: 0.25, about: 'low, characterful woodwind lines' }),
  sampled('alto-sax', 'Alto Sax', 'Woodwinds', 'alto_sax', C3, C6, [C3 + 1, C5 + 8], { release: 0.25, about: 'soulful solos and hooks' }),
  sampled('tenor-sax', 'Tenor Sax', 'Woodwinds', 'tenor_sax', C2, C5, [A2, C5 + 3], { release: 0.25, about: 'husky solos and ballads' }),
  sampled('pan-flute', 'Pan Flute', 'Woodwinds', 'pan_flute', C4, C7, [C4, C6], { release: 0.4, about: 'breathy, folky melodies' }),
  sampled('harmonica', 'Harmonica', 'Woodwinds', 'harmonica', C3, C6, [C4, C6], { release: 0.2, about: 'bluesy, folky lead lines' }),

  // Voices
  sampled('choir', 'Choir Aahs', 'Voices', 'choir_aahs', C3, C6, [C3, G5], { release: 0.8, about: 'big wordless choir chords' }),
  sampled('voice-oohs', 'Voice Oohs', 'Voices', 'voice_oohs', C3, C6, [C3, G5], { release: 0.8, about: 'soft backing voices' }),

  // Synths
  synth('lead', 'Synth Lead', 'Synths', 'melodic', 81, [C4, C6], 'bright synth lead for hooks'),
  synth('pad', 'Synth Pad', 'Synths', 'melodic', 89, [C3, C5], 'slow electronic background chords'),
  synth('pluck', 'Synth Pluck', 'Synths', 'melodic', 45, [C4, C6], 'short, soft synth plucks'),
  sampled('square-lead', 'Square Lead', 'Synths', 'lead_1_square', C3, C7, [C4, C6], { release: 0.2, about: 'hollow, video game melodies' }),
  sampled('saw-lead', 'Saw Lead', 'Synths', 'lead_2_sawtooth', C3, C7, [C4, C6], { release: 0.2, about: 'sharp, buzzing dance leads' }),
  sampled('warm-pad', 'Warm Pad', 'Synths', 'pad_2_warm', C2, C6, [C3, C5], { release: 1.5, about: 'soft background chords' }),
  sampled('poly-pad', 'Polysynth Pad', 'Synths', 'pad_3_polysynth', C2, C6, [C3, C5], { release: 1, about: 'steady vintage synth chords' }),
  sampled('halo-pad', 'Halo Pad', 'Synths', 'pad_7_halo', C2, C6, [C3, C5], { release: 1.5, about: 'airy, choir-like background' }),
  sampled('sweep-pad', 'Sweep Pad', 'Synths', 'pad_8_sweep', C2, C6, [C3, C5], { release: 1.5, about: 'slowly opening, dreamy background' }),
  studioSynth('warm-poly', 'Warm Poly', 'Synths', 'melodic', 90, [C3, C5], 'soft eighties and indie synth chords'),
  studioSynth('glass-bells', 'Glass Bells', 'Synths', 'melodic', 98, [C4, C6], 'short bells for hip-hop and pop melodies'),
  studioSynth('dark-pad', 'Dark Pad', 'Synths', 'melodic', 89, [C3, C5], 'muffled, slowly moving moods for hip-hop'),
  studioSynth('soft-lead', 'Soft Lead', 'Synths', 'melodic', 80, [G3, A5], 'round, singing synth melodies'),

  // World
  sampled('sitar', 'Sitar', 'World', 'sitar', C3, C6, [C3, C5 + 7], { release: 0.8, about: 'Indian melodies and drones' }),
  sampled('koto', 'Koto', 'World', 'koto', C3, C7, [C4, C6], { release: 0.8, about: 'Japanese plucked melodies' }),
  sampled('banjo', 'Banjo', 'World', 'banjo', C3, C6, [C3, C5 + 7], { release: 0.5, about: 'bluegrass and country picking' }),
  sampled('shakuhachi', 'Shakuhachi', 'World', 'shakuhachi', C4, C7, [C4, C6], { release: 0.3, about: 'breathy Japanese flute lines' })
] as const satisfies readonly InstrumentDef[]

export type InstrumentId = (typeof CATALOG)[number]['id']

export const INSTRUMENT_IDS = CATALOG.map((d) => d.id) as readonly InstrumentId[]

const BY_ID = new Map<string, InstrumentDef>(CATALOG.map((d) => [d.id, d]))

/** Definition for an id; unknown ids get the FM keys so a bad file still plays. */
export const instrumentDef = (id: string): InstrumentDef => BY_ID.get(id) ?? BY_ID.get('keys')!

export const isInstrument = (id: unknown): id is InstrumentId => typeof id === 'string' && BY_ID.has(id)
export const isDrumKit = (id: string) => instrumentDef(id).role === 'drums'
export const isBassRole = (id: string) => instrumentDef(id).role === 'bass'

/** Instruments grouped for the picker: in each group the studio ones first, then catalog order. */
export function instrumentGroups(): { category: Category; items: InstrumentDef[] }[] {
  const all: readonly InstrumentDef[] = CATALOG
  return CATEGORIES.map((category) => {
    const mine = all.filter((d) => d.category === category)
    return { category, items: [...mine.filter((d) => d.studio), ...mine.filter((d) => !d.studio)] }
  }).filter((g) => g.items.length)
}

const NOTE_FILE = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

/** File name stem for a MIDI note, matching the sample folders ("Eb4"). */
export const sampleNoteName = (midi: number) => `${NOTE_FILE[midi % 12]}${Math.floor(midi / 12) - 1}`

/** The recorded notes of a sampled instrument (every minor third from lo to hi). */
export function sampleNotes(def: SampledDef): number[] {
  const out: number[] = []
  for (let m = def.lo; m <= def.hi; m += 3) out.push(m)
  return out
}

/** The loudest velocity each strength is for, softest first, by how many strengths there are. */
const STRENGTHS: Record<number, readonly number[]> = { 1: [1], 2: [0.6, 1], 3: [0.5, 0.8, 1] }

/** Which of `layers` strengths a velocity plays, from 0 (softest). */
export const strengthOf = (velocity: number, layers: number): number => {
  const i = STRENGTHS[layers].findIndex((top) => velocity <= top + 1e-6)
  return i < 0 ? layers - 1 : i
}

const TAKES = 'abcd'
/** The file of a layered instrument's note, under /samples. */
export const layerFile = (def: LayeredDef, midi: number, layer: number, take = 0) =>
  `${def.id}/${sampleNoteName(midi)}-${layer + 1}${def.takes > 1 ? TAKES[take] : ''}.mp3`
/** The file of one hit of a layered kit, under /samples. */
export const hitFile = (def: HitsDef, sound: DrumSound, layer: number, take: number) => `${def.id}/${sound}-${layer + 1}${TAKES[take]}.wav`

const count = (n: number) => Array.from({ length: n }, (_, i) => i)

/** Every file an instrument plays, under /samples. */
export function sampleFiles(def: InstrumentDef): string[] {
  switch (def.kind) {
    case 'synth': return []
    case 'sampled': return sampleNotes(def).map((m) => `${def.sample}/${sampleNoteName(m)}.mp3`)
    case 'kit': return Object.values(def.sounds ?? {}).map((f) => `drums/${f}.wav`)
    case 'layered': return def.notes.flatMap((m) => count(def.layers).flatMap((l) => count(def.takes).map((t) => layerFile(def, m, l, t))))
    case 'hits': return (Object.entries(def.hits) as [DrumSound, readonly number[]][]).flatMap(([s, takes]) => takes.flatMap((n, l) => count(n).map((t) => hitFile(def, s, l, t))))
  }
}

/** Level correction (dB) measured per instrument so they sit together in a mix. */
export const sampleGainDb = (id: string): number => SAMPLE_GAIN_DB[id] ?? 0
