import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

export const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>

/** A labelled field. `hint` is read out with it. */
export function Field({ label, hint, wide, children }: { label: string; hint?: ReactNode; wide?: boolean; children: (a: { id: string; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId()
  return (
    <div className={wide ? 'rel-field wide' : 'rel-field'}>
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(hint ? { 'aria-describedby': `${id}h` } : {}) })}
      {hint && <small id={`${id}h`}>{hint}</small>}
    </div>
  )
}

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T | null; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([id, name]) => <button key={id} className={value === id ? 'on' : ''} aria-pressed={value === id} onClick={() => onChange(id)}>{name}</button>)}
    </div>
  )
}

export const YesNo = ({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean) => void }) =>
  <Choice label={label} value={value === null ? null : value ? 'yes' : 'no'} options={[['yes', 'Yes'], ['no', 'No']]} onChange={(v) => onChange(v === 'yes')} />

/** Copies a value and says so. */
export function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'' | 'done' | 'failed'>('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    setState(await navigator.clipboard.writeText(text).then(() => 'done' as const, () => 'failed' as const))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState(''), 2000)
  }
  return <button className="rel-copy" onClick={() => void copy()} aria-label={`Copy ${label}`}><span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Select it' : 'Copy'}</span></button>
}

/** A picture from a file, without needing an address for it. */
export function Picture({ file, size, label }: { file: Blob; size: number; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let current = true
    void createImageBitmap(file, { resizeWidth: size * 2, resizeHeight: size * 2, resizeQuality: 'high' }).then((bmp) => {
      if (current) ref.current?.getContext('2d')?.drawImage(bmp, 0, 0)
      bmp.close()
    }, () => {})
    return () => { current = false }
  }, [file, size])
  return <canvas ref={ref} width={size * 2} height={size * 2} role="img" aria-label={label} />
}

/** "Fri 5 February 2027" */
export const longDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
