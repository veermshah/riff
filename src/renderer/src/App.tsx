import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { creditAi } from '@shared/backing'
import { AI_NAMES } from '@shared/chatgpt'
import { audioIds, emptyProject, isBlank, loopOf, MAX_LANES, newLane, newTakeId, type Take } from '@shared/project'
import { DEFAULT_TUNE } from '@shared/song'
import { importMidiFile } from '@shared/midiImport'
import type { FileKind, PickedFile, Settings } from '@shared/ipc'
import { api } from './lib/api'
import { audioSeconds, fromBuffer } from './lib/audio'
import { isCancelled } from './lib/audioJobs'
import { isHeld, onHeld, putAudio, storeHeld } from './lib/audioStore'
import { demoProject } from './lib/demo'
import { loadInstrument } from './lib/samples'
import { blankRecord, loadSong, saveSong, type SongRecord } from './lib/library'
import { packProject, PROJECT_FILE, unpackProject } from './lib/projectFile'
import { holdSong } from './lib/songLock'
import { useAppShell } from './hooks/useAppShell'
import { useSyncedSong } from './hooks/useAccount'
import { useAudioPrefs, useOutput } from './hooks/useAudioPrefs'
import { useBacking } from './hooks/useBacking'
import { progressText, useComposer } from './hooks/useComposer'
import { StudioContext, type Studio, type Tab } from './hooks/studio'
import { useConnector } from './hooks/useConnector'
import { useKeys } from './hooks/useKeys'
import { usePlayer } from './hooks/usePlayer'
import { useProject } from './hooks/useProject'
import { useRecorder } from './hooks/useRecorder'
import { useTakes } from './hooks/useTakes'
import { useVocals } from './hooks/useVocals'
import { AiStatus } from './components/AiStatus'
import { ArrangeTab, newPart } from './components/ArrangeTab'
import { AudioSetup } from './components/AudioSetup'
import { Cassette } from './components/Cassette'
import { ChatPanel } from './components/ChatPanel'
import { KeycapIcon, LoopIcon, PlayIcon, RedoIcon, SlidersIcon, SongsIcon, StopIcon, UndoIcon } from './components/Icons'
import { ExportMenu } from './components/ExportMenu'
import { isTextEntry, KeyboardPanel } from './components/KeyboardPanel'
import { LibraryModal } from './components/LibraryModal'
import { LyricsPanel } from './components/LyricsPanel'
import { MixTab } from './components/MixTab'
import { NewVersion } from './components/NewVersion'
import { NotebookPanel, openNotebook } from './components/NotebookPanel'
import { Popover } from './components/Popover'
import { RecordTab } from './components/RecordTab'
import { ReleaseTab } from './components/ReleaseTab'
import { SettingsModal } from './components/SettingsModal'
import { SongSettings } from './components/SongSettings'
import { StartScreen } from './components/StartScreen'
import { SyncStatus } from './components/SyncStatus'
import { WorkStatus, type Job } from './components/WorkStatus'

const TABS: [Tab, string][] = [['write', 'Write'], ['arrange', 'Arrange'], ['record', 'Record'], ['mix', 'Mix'], ['release', 'Release']]
const AUDIO_FILE: FileKind = { label: 'Audio', ext: ['wav', 'mp3', 'flac', 'm4a', 'ogg', 'aac', 'webm'] }
const MIDI_FILE: FileKind = { label: 'MIDI', ext: ['mid', 'midi'] }

interface Props {
  record: SongRecord
  hasLibrary: boolean
  /** `tab` is the screen to open it on. */
  onOpen: (r: SongRecord, tab?: Tab) => void
  startTab?: Tab
}

export default function App({ record, hasLibrary, onOpen, startTab = 'arrange' }: Props) {
  const { project, latest, edit, history, turns, setTurns, saved, unsaved, saveNow, elsewhere, hold } = useProject(record)
  const audio = useAudioPrefs()
  const player = usePlayer(project, audio.prefs)
  useOutput(audio.prefs, audio.devices, player.engine)
  const takes = useTakes(project, player.engine)

  const [status, setStatus] = useState('')
  const flash = useCallback((msg: string) => {
    setStatus(msg)
    window.setTimeout(() => setStatus((s) => (s === msg ? '' : s)), 3000 + msg.length * 30)
  }, [])

  const [settings, setSettings] = useState<Settings>({ ai: 'anthropic', models: { anthropic: '', chatgpt: '' }, hasKey: false, chatgpt: { account: null, saved: [] } })
  useEffect(() => {
    void api.getSettings().then(setSettings)
    // A sign-in can also end by itself.
    return api.desktop?.on('ai:settings', setSettings)
  }, [])
  /** 'setup' is the first-run step, opened when you ask for something that needs an AI. */
  const [settingsOpen, setSettingsOpen] = useState<false | 'settings' | 'setup'>(false)
  const retry = useRef<(() => void) | null>(null)

  const [tab, setTab] = useState<Tab>(startTab)
  const [selected, setSelected] = useState<string | null>(null)
  const [scope, setScope] = useState<'song' | 'section'>('song')
  const [showKeys, setShowKeys] = useState(false)
  const [keysRecording, setKeysRecording] = useState(false)
  const [showLibrary, setShowLibrary] = useState(false)
  const [showAudio, setShowAudio] = useState(false)
  const [working, setWorking] = useState('')
  const job = useRef<Job | null>(null)

  const vocals = useVocals({ project, latest, edit, takes, flash })
  const recorder = useRecorder({ latest, player, prefs: audio.prefs, vocals, flash, onDevices: audio.refresh, hold })
  const backing = useBacking({ latest, edit, takes, whenIdle: recorder.whenIdle, flash })
  const keys = useKeys({ open: showKeys, project, player, edit, selected, onSelect: setSelected })

  useConnector({ latest, edit, recording: recorder.busy, elsewhere, flash })
  useSyncedSong({ record, latest, turns, edit, hold, elsewhere, recording: recorder.busy, flash, moveTo: (copy) => onOpen(copy, tab) })

  const composer = useComposer({
    latest, edit, turns, setTurns, settings, whenIdle: recorder.whenIdle,
    onNeedSetup: (again) => {
      retry.current = again
      setSettingsOpen('setup')
    },
    onDone: (p) => {
      if (!p.parts.some((t) => t.id === selected)) setSelected(p.parts[0]?.id ?? null)
      const grown = p.slots.length > 1 && player.placed.length === 1
      if (grown) player.setLooping(false)
      // Give the new song a moment to reach the engine.
      setTimeout(() => {
        if (grown) player.select(p.slots[0].id)
        if (!player.engine?.playing) void player.play()
      }, 50)
    }
  })

  const { section } = player
  const loop = useMemo(() => loopOf(project, section.id), [project, section.id])
  const isLoop = project.slots.length === 1
  // Before there is a song or a conversation, the start screen has the page to itself. Only the notebook comes before that.
  const started = !isBlank(project) || turns.length > 0 || tab === 'write'
  const empty = !project.parts.length && !project.lanes.length
  /** Its parts are laid out from a plan, and there is no music in them yet. */
  const planned = empty && !!project.idea?.sections?.length

  const ask = (prompt: string, which = scope) => {
    if (tab === 'write') setTab('arrange')
    void composer.send(prompt, which === 'section' ? { section: section.id } : {})
  }

  // Recordings that only exist in memory, or a song that can't be stored.
  const heldTakes = useSyncExternalStore(onHeld, () => audioIds(latest.current).filter(isHeld).join(' '))
  const atRisk = unsaved || !!heldTakes
  useEffect(() => {
    if (!atRisk) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [atRisk])

  /** Take the song over from another window, which first saves what it has. */
  const takeOver = async () => {
    await holdSong(project.id, true)
    await new Promise((r) => setTimeout(r, 700))
    onOpen((await loadSong(project.id)) ?? record)
  }

  const stopAll = () => {
    if (recorder.busy) recorder.stop()
    else player.toggle()
    setKeysRecording(false)
  }

  // Keyboard shortcuts
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {})
  shortcuts.current = (e) => {
    const typing = isTextEntry(e.target as Element) || (e.target as Element).tagName === 'SELECT'
    if (e.key === 'Escape' && typing) (e.target as HTMLElement).blur()
    if (typing || showAudio || showLibrary || settingsOpen) return
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey
    if (e.code === 'Backquote' && plain) {
      e.preventDefault()
      toggleKeys()
    } else if (e.code === 'Space') {
      e.preventDefault()
      stopAll()
    } else if (e.code === 'KeyR' && plain && tab === 'record' && !e.repeat) {
      e.preventDefault()
      document.querySelector<HTMLButtonElement>('.rec.big')?.click()
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !recorder.busy) {
      e.preventDefault()
      if (e.shiftKey) history.redo()
      else history.undo()
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleKeys = () => {
    setShowKeys((v) => !v || tab !== 'arrange')
    setKeysRecording(false)
    setTab('arrange')
  }

  const toggleKeysRecording = async () => {
    if (keysRecording) return setKeysRecording(false)
    player.setLooping(true)
    if (!player.playing) await player.play({ loop: player.loopRange })
    setKeysRecording(true)
  }

  const buildBand = () => {
    if (!keys.target) return
    setKeysRecording(false)
    const { name } = keys.target
    const others = keys.loop.tracks.some((t) => t.id !== keys.target!.id && t.notes.length)
    ask(others
      ? `Rework the other parts so they fit my played part "${name}" closely. Keep my part exactly as played.`
      : `I played "${name}" myself. Build a full band around it: drums, a bassline that follows my harmony, and one or two more parts that complement it. Keep my part exactly as played, and pick a tempo-appropriate groove for ${project.bpm} bpm.`, 'section')
  }

  const writeMelody = () => void composer.send('Write a singable vocal melody for my lyrics, one note per syllable.', { task: 'melody' })

  // -- Files --------------------------------------------------------------------

  const work: Studio['work'] = async (label, run, cancel = false) => {
    if (working) return
    const mine: Job = { abort: new AbortController(), cancel, done: -1 }
    job.current = mine
    setWorking(label)
    try {
      await takes.ready()
      const done = await run({ signal: mine.abort.signal, onProgress: (d) => { mine.done = d } })
      if (done) flash(done)
    } catch (err) {
      if (isCancelled(err)) return
      console.error(err)
      flash(err instanceof Error && err.message ? err.message.slice(0, 200) : 'Something went wrong. Try again.')
    } finally {
      setWorking('')
    }
  }

  const saveFile = () => work('Packing your song…', async () => {
    const path = await api.saveFile(await packProject(latest.current), project.title, PROJECT_FILE)
    return path && `Saved ${path}`
  })

  const openPicked = (pick: () => Promise<PickedFile | null>) => work('Opening…', async () => {
    const file = await pick()
    if (!file) return
    const opened = blankRecord(await unpackProject(file.bytes))
    await saveSong(opened)
    onOpen(opened)
  })
  const openFile = () => openPicked(() => api.openFile(PROJECT_FILE))

  useAppShell({
    free: !working && !recorder.busy,
    onFile: (file) => openPicked(async () => file),
    onError: flash,
    onMenu: (pick) => {
      if (recorder.busy) return
      if (pick === 'undo') history.undo()
      else if (pick === 'redo') history.redo()
      else if (!empty) void saveFile()
    }
  })

  const importMidi = () => work('Reading the notes…', async () => {
    const file = await api.openFile(MIDI_FILE)
    if (!file) return
    const { project: song, notes } = importMidiFile(file.bytes, file.name.replace(/\.\w+$/, ''))
    // What came across, and what didn't, is waiting in the conversation.
    const opened = { ...blankRecord(song), turns: [{ role: 'assistant' as const, text: notes }] }
    await saveSong(opened)
    onOpen(opened)
  })

  const importAudio = () => work('Reading the audio…', async () => {
    if (latest.current.lanes.length >= MAX_LANES) throw new Error(`A song can have ${MAX_LANES} audio tracks. Delete one to add another.`)
    const file = await api.openFile(AUDIO_FILE)
    if (!file) return
    const sr = player.engine?.sampleRate ?? 44100
    const decoded = await new OfflineAudioContext(2, 1, sr).decodeAudioData(new Uint8Array(file.bytes).buffer).catch(() => {
      throw new Error("That file isn't audio Riff can read. Try WAV, MP3 or FLAC.")
    })
    const stored = fromBuffer(decoded)
    const take: Take = { id: newTakeId(), name: file.name.replace(/\.\w+$/, '').slice(0, 60), kind: 'imported', start: player.cursor, duration: audioSeconds(stored), tune: { ...DEFAULT_TUNE, on: false } }
    await putAudio(take.id, 'raw', stored)
    await takes.setTake(take.id, stored)
    const lane = { ...newLane(take.name.slice(0, 40), 'music'), takes: [take], clips: [{ id: `c${take.id}`, take: take.id, start: take.start, offset: 0, length: take.duration }] }
    edit((p) => ({ ...p, lanes: [...p.lanes, lane] }))
    setSelected(lane.id)
  })

  const loadDemo = () => {
    const p = demoProject()
    // Undo brings the blank page back; the song itself is a new one in the library.
    history.set({ ...p, id: project.id })
    setTurns([])
    setSelected(p.parts[0]?.id ?? null)
    setTab('arrange')
    // Sound has to be allowed within the click; the recordings may take a moment longer.
    player.engine?.unlock()
    const ready = Promise.all(p.parts.map((x) => loadInstrument(x.instrument))).catch(() => {})
    void Promise.race([ready, new Promise((r) => setTimeout(r, 3000))]).then(() => setTimeout(() => void player.play(), 50))
  }

  const startBlank = () => {
    const { notes: _none, ...part } = newPart('Track 1')
    edit((p) => ({ ...p, parts: [part] }))
    setSelected(part.id)
  }

  const studio: Studio = {
    project, latest, edit, history, player, takes, vocals, backing, recorder, audio, settings, composer, selected, setSelected, tab, setTab, flash, work, working,
    withAi: (run) => {
      if (settings.ai) return run()
      retry.current = run
      setSettingsOpen('setup')
    },
    openSettings: () => setSettingsOpen('settings')
  }

  return (
    <StudioContext value={studio}>
    <div className="app">
      <header className="topbar">
        <div className="brand">Riff</div>
        <button className={`play${player.playing ? ' on' : ''}`} onClick={stopAll} title="Play / stop (Space)" aria-label={player.playing ? 'Stop' : 'Play'} disabled={empty && !showKeys}>
          {player.playing ? <StopIcon /> : <PlayIcon />}
        </button>
        {started && (
          <button className={`icon loop${player.looping ? ' on' : ''}`} aria-pressed={player.looping} disabled={recorder.busy} onClick={() => player.setLooping(!player.looping)} title={player.looping ? `Playing the ${player.region ? 'selection' : section.name} round and round` : 'Playing the song through. Click to loop this section'}>
            <LoopIcon />
          </button>
        )}
        <SongSettings project={project} edit={edit} disabled={recorder.busy} />
        {started && saved && !atRisk && !elsewhere && <span className="saved" title="Your song is saved on this computer automatically">Saved</span>}
        <SyncStatus onOpen={() => setSettingsOpen('settings')} />
        <span className="spacer" />
        <button onClick={history.undo} disabled={!history.canUndo || recorder.busy} className="icon" title="Undo (Ctrl+Z)" aria-label="Undo"><UndoIcon /></button>
        <button onClick={history.redo} disabled={!history.canRedo || recorder.busy} className="icon" title="Redo (Ctrl+Shift+Z)" aria-label="Redo"><RedoIcon /></button>
        <button className={showKeys && tab === 'arrange' ? 'on' : ''} onClick={toggleKeys} disabled={recorder.busy} title="Play with your keyboard (`)"><KeycapIcon /> Keys</button>
        <button onClick={() => setShowLibrary(true)} disabled={recorder.busy} title="All your songs"><SongsIcon /> Songs</button>
        <Popover className={empty ? '' : 'primary'} label={working ? 'Working…' : 'Export'} align="right" title="Download or save your song">
          {(close) => <ExportMenu close={close} empty={empty} onSaveFile={saveFile} onOpenFile={openFile} onImportMidi={importMidi} />}
        </Popover>
        <button className="icon" onClick={() => setSettingsOpen('settings')} title="Settings" aria-label="Settings"><SlidersIcon /></button>
      </header>
      <NewVersion />

      {elsewhere ? (
        <p className="alert">
          This song is open in another window, so changes you make here are not saved.{' '}
          <button onClick={() => void takeOver()}>Use it here</button>
        </p>
      ) : atRisk && (
        <p className="alert">
          This song is not being saved. The storage on this computer is full or blocked, so keep a project file before you close Riff.{' '}
          <button className="primary" disabled={!!working} onClick={saveFile}>Save project file</button>{' '}
          <button onClick={() => void storeHeld().then(saveNow).then((ok) => flash(ok ? 'Saved on this computer again.' : 'Still no room. Free up some space, then try again.'))}>Try again</button>
        </p>
      )}

      <div className="body">
        {started && (
          <div className="side">
            <Cassette song={loop} playing={player.playing} position={player.sectionPosition} onTitle={(title) => edit((p) => ({ ...p, title }), false)} />
            <ChatPanel
              turns={turns}
              busy={composer.busy}
              progress={composer.held ? 'Finished. It goes in when you stop recording.' : progressText(composer.progress)}
              scope={scope}
              sectionName={section.name}
              isLoop={isLoop}
              study={project.study}
              onForgetStudy={() => edit((p) => ({ ...p, study: undefined }))}
              onScope={setScope}
              onSend={ask}
              onCancel={composer.cancel}
            />
            <AiStatus />
          </div>
        )}
        <div className="main-col">
          {started && (
            <nav className="tabs">
              {TABS.map(([id, name]) => <button key={id} className={tab === id ? 'on' : ''} aria-current={tab === id ? 'page' : undefined} disabled={recorder.busy && tab !== id} onClick={() => setTab(id)}>{name}</button>)}
            </nav>
          )}
          {!started || (tab === 'arrange' && empty && !planned && !showKeys) ? (
            <div className="sheet blank">
              <main className="arrange">
                <StartScreen
                  busy={composer.busy}
                  progress={composer.held ? 'Finished. It goes in when you stop recording.' : progressText(composer.progress)}
                  error={turns.at(-1)?.error ? turns.at(-1)!.text : null}
                  onCreate={(p, whole) => ask(p, whole ? 'song' : 'section')}
                  onCancel={composer.cancel}
                  onPlayKeys={toggleKeys}
                  onDemo={loadDemo}
                  onBlank={startBlank}
                  onNotes={() => { openNotebook(); setTab('write') }}
                  onOpen={openFile}
                  onLibrary={hasLibrary ? () => setShowLibrary(true) : null}
                />
              </main>
            </div>
          ) : tab === 'mix' ? <MixTab /> : tab === 'release' ? <ReleaseTab /> : tab === 'write' ? (
            <>
            <NotebookPanel />
            <LyricsPanel
              project={project}
              canCompose={!!settings.ai}
              composing={composer.busy}
              onType={(lyrics) => edit((p) => ({ ...p, lyrics, ...(lyrics.trim() ? {} : { ai: { ...p.ai, lyrics: false } }) }), false)}
              onAccept={(lyrics) => edit((p) => creditAi({ ...p, lyrics }, 'lyrics', AI_NAMES[settings.ai ?? 'anthropic']))}
              onSingIt={writeMelody}
              onOpenVocals={() => setTab('record')}
              onOpenSettings={() => setSettingsOpen('settings')}
            />
            </>
          ) : tab === 'arrange' ? (
            <>
              {showKeys && (
                <KeyboardPanel
                  song={keys.loop}
                  target={keys.target}
                  engine={player.engine}
                  position={player.sectionPosition}
                  playing={player.playing}
                  recording={keysRecording}
                  busy={composer.busy}
                  canCompose
                  onToggleRecord={toggleKeysRecording}
                  onRecordNotes={keys.record}
                  onClear={keys.clear}
                  onBuildBand={buildBand}
                  onClose={() => setShowKeys(false)}
                />
              )}
              <ArrangeTab
                project={project}
                player={player}
                edit={edit}
                selected={selected}
                onSelect={setSelected}
                onWriteSection={composer.busy ? null : () => (planned ? ask('Write the music for the song I planned.', 'song') : ask(`Write the ${section.name}, fitting the rest of the song.`, 'section'))}
              />
            </>
          ) : (
            <RecordTab
              project={project}
              player={player}
              edit={edit}
              takes={takes}
              vocals={vocals}
              recorder={recorder}
              audio={audio}
              composing={composer.busy}
              selected={selected}
              onSelect={setSelected}
              onSetup={() => setShowAudio(true)}
              onImport={importAudio}
              onWriteMelody={writeMelody}
              onWriteLyrics={() => setTab('write')}
            />
          )}
        </div>
      </div>

      {working ? <WorkStatus label={working} job={job} /> : status && <div className="status" role="status">{status}</div>}
      {showAudio && <AudioSetup audio={audio} recorder={recorder} onClose={() => setShowAudio(false)} />}
      {showLibrary && (
        <LibraryModal
          openId={project.id}
          onOpen={onOpen}
          onNew={() => onOpen(blankRecord(emptyProject()))}
          onOpenFile={() => { setShowLibrary(false); void openFile() }}
          onClose={() => setShowLibrary(false)}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          settings={settings}
          setup={settingsOpen === 'setup'}
          onChange={setSettings}
          onReady={() => {
            setSettingsOpen(false)
            const again = retry.current
            retry.current = null
            again?.()
          }}
          onClose={() => {
            setSettingsOpen(false)
            retry.current = null
          }}
        />
      )}
    </div>
    </StudioContext>
  )
}
