import { afterEach, describe, expect, it } from 'vitest'
import { AceStep, readPoll } from '../src/main/backing/aceStep'
import { BackingError, explain } from '../src/main/backing/http'
import { checkKey, lastEvent, makeOnDemo } from '../src/main/backing/huggingFace'
import type { BackingJob, BackingProgress } from '../src/shared/backingCalls'
import { mockAceStep, readWav, wavOf, type Behaviour, type Mock } from './mocks/aceStep'

let mock: Mock | null = null
afterEach(async () => {
  await mock?.close()
  mock = null
})

const QUICK = { poll: 15, patience: 250, limit: 900 }
const song = () => new Uint8Array(wavOf([Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i / 20) * 0.5)]))
const job = (over: Partial<BackingJob> = {}): BackingJob => ({ id: 'j1', where: 'computer', task: 'follow', prompt: 'warm soul', bpm: 96, key: 'C minor', seconds: 30, follow: 0.6, seed: 7, ...over })

async function make(over: Partial<BackingJob> = {}, behaviour: Partial<Behaviour> = {}, during?: (m: Mock, stop: () => void) => void) {
  mock ??= await mockAceStep(0, { jobMs: 60, ...behaviour })
  Object.assign(mock.behaviour, behaviour)
  const stages: Omit<BackingProgress, 'id'>[] = []
  const stop = new AbortController()
  during?.(mock, () => stop.abort())
  const done = await new AceStep(mock.url, QUICK).make(job(over), over.task === 'new' ? null : song(), (p) => stages.push(p), stop.signal).catch((err: unknown) => {
    if (err instanceof BackingError) return err
    throw err
  })
  return { done, stages, mock }
}

const problemOf = async (...args: Parameters<typeof make>) => {
  const { done } = await make(...args)
  return done instanceof BackingError ? done.problem : 'worked'
}

describe('talking to ACE-Step', () => {
  it('sends the song to be followed and brings the music back', async () => {
    const { done, stages, mock } = await make()
    if (done instanceof BackingError) throw done
    expect(readWav(Buffer.from(done.audio))[0]).toHaveLength(24000)
    expect(done.model).toBe('acestep-v15-turbo')
    const { fields, src } = mock.jobs[0]
    expect(src?.length).toBe(song().length)
    expect(fields).toMatchObject({ task_type: ['cover'], audio_cover_strength: ['0.6'], bpm: ['96'], key_scale: ['C minor'], lyrics: ['[Instrumental]'], seed: ['7'], use_random_seed: ['false'], batch_size: ['1'], inference_steps: ['8'] })
    expect(stages[0].stage).toBe('sending')
    expect(stages.some((s) => s.stage === 'making' && s.amount! > 0)).toBe(true)
    expect(stages.at(-1)!.stage).toBe('fetching')
  })

  it('says when it is loading its model for the first time', async () => {
    const { done, stages } = await make({ task: 'new' }, { loaded: false, loadMs: 80 })
    expect(done).not.toBeInstanceOf(BackingError)
    expect(stages.map((s) => s.stage)).toContain('loading')
  })

  it('marks the part to make again', async () => {
    const { mock } = await make({ task: 'redo', range: [0.1, 0.3] })
    expect(mock.jobs[0].fields).toMatchObject({ task_type: ['repaint'], repainting_start: ['0.1'], repainting_end: ['0.3'], chunk_mask_mode: ['explicit'] })
  })

  it('plays around a voice only with the bigger model, and goes back afterwards', async () => {
    expect(await problemOf({ task: 'vocal', instruments: ['drums', 'bass'] })).toBe('bigger-model')
    const { done, mock } = await make({ task: 'vocal', instruments: ['drums', 'bass'] }, { disk: ['acestep-v15-turbo', 'acestep-v15-base'], loadMs: 30 })
    expect(done).not.toBeInstanceOf(BackingError)
    expect(mock.jobs[0].fields).toMatchObject({ task_type: ['complete'], track_classes: ['drums', 'bass'], inference_steps: ['50'], model: ['acestep-v15-base'] })
    await make({ task: 'vocal', instruments: ['drums'] })
    expect(mock.jobs[1].fields).toMatchObject({ task_type: ['lego'], track_name: ['drums'] })
    await make({ task: 'follow' })
    expect(mock.jobs[2].fields).toMatchObject({ task_type: ['cover'], model: ['acestep-v15-turbo'], inference_steps: ['8'] })
  })

  it('tells apart what can go wrong', async () => {
    expect(await problemOf({}, { fail: 'memory' })).toBe('memory')
    expect(await problemOf({}, { fail: 'preflight' })).toBe('memory')
    expect(await problemOf({}, { fail: 'download' })).toBe('download')
    expect(await problemOf({}, { fail: 'plain' })).toBe('failed')
    expect(await problemOf({}, { fail: 'empty' })).toBe('failed')
    expect(await problemOf({}, { fail: 'busy' })).toBe('busy')
    expect(await problemOf({}, { fail: 'locked' })).toBe('locked')
    expect(await problemOf({}, { fail: 'forget' })).toBe('forgotten')
    expect(await problemOf({}, { fail: '', jobMs: 60000 }, (_m, stop) => setTimeout(stop, 80))).toBe('cancelled')
    expect(await problemOf({}, { jobMs: 60000 })).toBe('slow')
  })

  it('waits out a short silence and gives up on a long one', async () => {
    expect(await problemOf({}, { jobMs: 200 }, (m) => {
      setTimeout(() => { m.behaviour.fail = 'drop' }, 60)
      setTimeout(() => { m.behaviour.fail = '' }, 180)
    })).toBe('worked')
    expect(await problemOf({}, { jobMs: 60000 }, (m) => setTimeout(() => void m.close(), 60))).toBe('lost')
    expect(await problemOf()).toBe('offline')
    mock = null
  })

  it('reads half-written answers without falling over', () => {
    expect(readPoll({ status: 0, result: '[{"prog' }).state).toBe('working')
    expect(readPoll(null).state).toBe('gone')
    expect(readPoll({ status: 1, result: '[{"file":"/v1/audio?path=x"}]' })).toMatchObject({ state: 'done', file: '/v1/audio?path=x' })
  })

  it('never shows log lines as an explanation', () => {
    expect(explain('Traceback (most recent call last): File "x.py"').message).not.toMatch(/Traceback/)
    expect(explain('Source audio is silent').message).toMatch(/Source audio is silent/)
  })
})

describe('the free demo', () => {
  const answers = (events: string, seen: { url: string; init?: RequestInit }[] = []) => (async (url: string, init?: RequestInit) => {
    seen.push({ url, init })
    return url.endsWith('/generate') ? Response.json({ event_id: 'abc' }) : new Response(events)
  }) as unknown as typeof fetch
  const ask = { prompt: 'warm soul', seconds: 5, seed: 1 }
  const run = (events: string, seen?: { url: string; init?: RequestInit }[]) => makeOnDemo(ask, null, () => {}, new AbortController().signal, answers(events, seen))

  it('sends a description and nothing else, and decodes what comes back', async () => {
    const seen: { url: string; init?: RequestInit }[] = []
    const audio = await run(`event: heartbeat\ndata: null\n\nevent: complete\ndata: ["data:audio/wav;base64,${Buffer.from('RIFFdata').toString('base64')}"]\n\n`, seen)
    expect(Buffer.from(audio).toString()).toBe('RIFFdata')
    expect(JSON.parse(seen[0].init!.body as string)).toEqual({ data: ['warm soul', '[Instrumental]', 10, 8, 7, 1, '', 0.8] })
    expect(seen[0].init!.headers).not.toHaveProperty('Authorization')
  })

  it('explains running out of free time', async () => {
    await expect(run('event: error\ndata: "You have exceeded your free GPU quota (120s requested vs. 60s left)."\n\n')).rejects.toMatchObject({ problem: 'quota' })
    await expect(run('event: error\ndata: null\n\n')).rejects.toMatchObject({ problem: 'failed' })
    expect(lastEvent('junk')).toEqual({ event: '', data: '' })
  })

  it('only accepts a key that can do nothing', async () => {
    const who = (accessToken: unknown) => (async () => Response.json({ auth: { accessToken } })) as unknown as typeof fetch
    const key = `hf_${'a'.repeat(34)}`
    expect((await checkKey(key, who({ role: 'fineGrained', fineGrained: { global: [], scoped: [] } }))).ok).toBe(true)
    expect((await checkKey(key, who({ role: 'write' }))).ok).toBe(false)
    expect((await checkKey(key, who({ role: 'fineGrained', fineGrained: { global: [], scoped: [{ permissions: ['repo.write'] }] } }))).ok).toBe(false)
    expect((await checkKey(key, who({ role: 'fineGrained', fineGrained: { global: [], scoped: [{ entity: { name: 'me' }, permissions: [] }], canReadGatedRepos: false } }))).ok).toBe(true)
    // A box Riff doesn't know about is still a ticked box.
    expect((await checkKey(key, who({ role: 'fineGrained', fineGrained: { global: [], scoped: [], canReadGatedRepos: true } }))).ok).toBe(false)
    expect((await checkKey(key, who({ role: 'fineGrained', fineGrained: { global: [], scoped: [], other: ['x'] } }))).ok).toBe(false)
    expect((await checkKey('nope', who({}))).ok).toBe(false)
  })
})
