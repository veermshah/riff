import { useRef } from 'react'

interface Props {
  label: string
  /** What it does for the song. */
  hint: string
  value: number
  min: number
  max: number
  step: number
  show: (v: number) => string
  /** Where a double click puts it back. */
  normal: number
  /** `first` is true once per drag or key press, for one undo step each. */
  onChange: (v: number, first: boolean) => void
}

/** A labelled control with its value beside it. Double-click puts it back. */
export function Slider({ label, hint, value, min, max, step, show, normal, onChange }: Props) {
  const fresh = useRef(true)
  const start = () => { fresh.current = true }
  return (
    <label className="mix-slider" title={`${hint} Double-click to reset.`}>
      <span className="mix-slider-head">{label} <em>{show(value)}</em></span>
      <input
        type="range" min={min} max={max} step={step} value={value} aria-valuetext={show(value)}
        onPointerDown={start} onKeyDown={start} onDoubleClick={() => onChange(normal, true)}
        onChange={(e) => {
          onChange(+e.target.value, fresh.current)
          fresh.current = false
        }}
      />
      <small>{hint}</small>
    </label>
  )
}
