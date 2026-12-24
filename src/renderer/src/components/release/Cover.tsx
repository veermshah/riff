import { useEffect, useMemo, useRef, useState } from 'react'
import { ARTS, COVER_SIZE, FONTS, LAYOUTS, LOOKS, MAX_ZOOM, PALETTES, cropOf, normalizeDesign, type CoverDesign } from '@shared/cover'
import { flatten } from '@shared/project'
import { SOURCES } from '@shared/readiness'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { api } from '../../lib/api'
import { drawCover, loadFonts, openPhoto, printCover } from '../../lib/cover'
import { Choice, Out } from './bits'

const JPG = { label: 'JPG picture', ext: ['jpg'] }
const PREVIEW = 840

/** Make the picture that goes with the song. */
export function Cover({ release }: { release: Release }) {
  const { project, work, working, flash } = useStudio()
  const { info, cover, setCover } = release
  const [design, setDesign] = useState(() => normalizeDesign(cover?.design))
  const [photo, setPhoto] = useState<{ file: Blob; bitmap: ImageBitmap } | null>(null)
  const [fonts, setFonts] = useState(0)
  const big = useRef<HTMLCanvasElement>(null)
  const small = useRef<HTMLCanvasElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const { sections, slots, parts } = project
  const song = useMemo(() => flatten(project), [sections, slots, parts, project.title]) // eslint-disable-line react-hooks/exhaustive-deps
  const [title, artist] = [project.title.trim(), info.artist.trim()]
  const change = (patch: Partial<CoverDesign>) => setDesign((d) => ({ ...d, ...patch }))

  // Pick up where the saved cover left off, also when it is read a moment later.
  useEffect(() => {
    if (!cover) return
    let current = true
    setDesign(normalizeDesign(cover.design))
    if (cover.photo) void openPhoto(cover.photo).then((bitmap) => current && setPhoto({ file: cover.photo!, bitmap }), () => {})
    return () => { current = false }
  }, [cover])
  useEffect(() => { void loadFonts(title + artist).then(() => setFonts((n) => n + 1)) }, [title, artist])

  const shown: CoverDesign = design.source === 'photo' && !photo ? { ...design, source: 'drawn' } : design
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const [a, b] = [big.current, small.current]
      if (!a || !b) return
      drawCover(a.getContext('2d')!, PREVIEW, { design: shown, song, title, artist, photo: photo?.bitmap ?? null })
      const g = b.getContext('2d')!
      g.imageSmoothingQuality = 'high'
      g.drawImage(a, 0, 0, b.width, b.height)
    })
    return () => cancelAnimationFrame(frame)
  }, [design, photo, song, title, artist, fonts]) // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (file: File | undefined) => {
    if (!file) return
    try {
      const bitmap = await openPhoto(file)
      setPhoto({ file, bitmap })
      change({ source: 'photo', x: 0.5, y: 0.5, zoom: 1 })
    } catch (err) {
      flash((err as Error).message)
    }
  }

  const noWords = design.layout === 'none'
  const printed = { title: noWords ? '' : title, artist: noWords ? '' : artist }
  const same = cover && JSON.stringify(normalizeDesign(cover.design)) === JSON.stringify(shown) && cover.title === printed.title && cover.artist === printed.artist && (shown.source === 'drawn' || cover.photo === photo?.file)
  const make = () => printCover({ design: shown, song, ...printed, photo: photo?.bitmap ?? null })
  const use = () => work('Printing the cover…', async () => {
    const file = await make()
    const kept = await setCover({ file, photo: shown.source === 'photo' ? photo!.file : null, design: shown, ...printed })
    return kept ? `Your cover is ready: ${COVER_SIZE} × ${COVER_SIZE}, ${(file.size / 1e6).toFixed(1)} MB.` : 'The cover is ready, but this browser couldn’t store it. Save it as a file so you don’t lose it.'
  })
  const save = () => work('Saving the cover…', async () => {
    const file = same ? cover.file : await make()
    const path = await api.saveFile(new Uint8Array(await file.arrayBuffer()), `${title} cover`, JPG)
    return path && `Saved ${path}`
  })

  const drag = useRef<{ x: number; y: number; from: CoverDesign } | null>(null)
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !photo) return
    const { width, height } = photo.bitmap
    const { side } = cropOf(width, height, d.from)
    const scale = side / e.currentTarget.getBoundingClientRect().width
    const [hw, hh] = [side / 2 / width, side / 2 / height]
    const keep = (v: number, half: number) => Math.min(1 - half, Math.max(half, v))
    change({ x: keep(keep(d.from.x, hw) - ((e.clientX - d.x) * scale) / width, hw), y: keep(keep(d.from.y, hh) - ((e.clientY - d.y) * scale) / height, hh) })
  }

  const byPhoto = shown.source === 'photo'
  const pixels = photo ? Math.round(cropOf(photo.bitmap.width, photo.bitmap.height, design).side) : 0
  const slider = (label: string, key: 'x' | 'y' | 'zoom', min: number, max: number) => (
    <label className="cov-slide"><span>{label}</span><input type="range" min={min} max={max} step={0.01} value={design[key]} onChange={(e) => change({ [key]: Number(e.target.value) })} /></label>
  )

  return (
    <section>
      <h3>Cover</h3>
      <div className="cov">
        <div className="cov-view">
          <canvas
            ref={big} width={PREVIEW} height={PREVIEW} className={byPhoto ? 'cov-big drag' : 'cov-big'} role="img" aria-label={`Cover for ${title}`}
            onPointerDown={(e) => { if (byPhoto) { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: design } } }}
            onPointerMove={onMove} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
          />
          <div className="cov-phone">
            <canvas ref={small} width={96} height={96} aria-hidden="true" />
            <div><b>{title || 'Untitled'}</b><span>{artist || 'Artist name'}</span></div>
            <small>On a phone</small>
          </div>
          <div className="setup-row">
            {!same && <button className="primary" onClick={() => void use()} disabled={!!working}>Use this cover</button>}
            <button onClick={() => void save()} disabled={!!working}>Save as a file</button>
            <span role="status">{same ? 'This is your cover.' : cover ? 'You changed it. Your cover stays the old one until you use this one.' : ''}</span>
          </div>
        </div>

        <div className="cov-set">
          <div className="cov-row">
            <span>Picture</span>
            <Choice label="Picture" value={shown.source} options={[['drawn', 'Drawn from your song'], ['photo', 'Your photo']]} onChange={(source) => (source === 'photo' && !photo ? picker.current?.click() : change({ source }))} />
            <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = '' }} />
          </div>
          {byPhoto ? (
            <>
              <div className="setup-row"><button onClick={() => picker.current?.click()}>Choose another photo</button></div>
              {slider('Zoom', 'zoom', 1, MAX_ZOOM)}
              {slider('Sideways', 'x', 0, 1)}
              {slider('Up, down', 'y', 0, 1)}
              <div className="cov-row"><span>Look</span><Choice label="Look" value={design.look} options={LOOKS.map(([a, b]) => [a, b])} onChange={(look) => change({ look })} /></div>
              {pixels < COVER_SIZE && design.look !== 'dots' && <p>This part of the photo is only {pixels} pixels wide, and a cover is {COVER_SIZE}. Stores send blurry covers back. Zoom out, choose a larger photo, or use “Printed dots”, which stays sharp.</p>}
            </>
          ) : (
            <div className="cov-row">
              <span>Drawing</span>
              <Choice label="Drawing" value={design.art} options={ARTS.map(([a, b]) => [a, b])} onChange={(art) => change({ art })} />
              <div className="setup-row"><button onClick={() => change({ seed: design.seed + 1 })}>Draw another one</button></div>
            </div>
          )}
          <div className="cov-row">
            <span>Colours</span>
            <div className="cov-inks" role="group" aria-label="Colours">
              {PALETTES.map((p) => <button key={p.id} className={design.palette === p.id ? 'on' : ''} aria-pressed={design.palette === p.id} aria-label={p.name} title={p.name} onClick={() => change({ palette: p.id })}><i style={{ background: p.dark }} /><i style={{ background: p.light }} /><i style={{ background: p.paper }} /></button>)}
            </div>
          </div>
          <div className="cov-row"><span>Words</span><Choice label="Words" value={design.layout} options={LAYOUTS.map(([a, b]) => [a, b])} onChange={(layout) => change({ layout })} /></div>
          {!noWords && (
            <div className="cov-row">
              <span>Letters</span>
              <div className="cov-fonts" role="group" aria-label="Letters">
                {FONTS.map((f) => <button key={f.id} className={design.font === f.id ? 'on' : ''} aria-pressed={design.font === f.id} style={{ fontFamily: f.family, fontWeight: f.weight }} onClick={() => change({ font: f.id })}>{f.name}</button>)}
              </div>
            </div>
          )}
        </div>
      </div>
      <h3>What stores refuse</h3>
      <ul className="cov-rules">
        <li>Web addresses, @names, #tags, QR codes, prices, and logos of shops or social media. Check the background of your photo too.</li>
        <li>Words other than your title and artist name. They have to match exactly, and Riff prints them that way.</li>
        <li>Pictures you may not use. Take the photo yourself, or make sure you have a licence.</li>
        <li><strong>No AI pictures that look like a real person, on your cover or your profile.</strong> Spotify can mark you as an AI persona for that and stop recommending your music, although you are a real singer. <Out href={SOURCES.aiPersona}>Spotify about AI personas</Out></li>
      </ul>
      <p><Out href={SOURCES.routenoteCover}>RouteNote’s rules for covers</Out>, <Out href={SOURCES.soundonRules}>SoundOn’s rules</Out></p>
    </section>
  )
}
