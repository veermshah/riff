import { describe, expect, it } from 'vitest'
import { cropOf, normalizeDesign, plainJpeg } from '../src/shared/cover'

const segment = (kind: number, body: number[]) => [0xff, kind, (body.length + 2) >> 8, (body.length + 2) & 255, ...body]

describe('the cover file', () => {
  it('loses its colour profile, rotation note and comments, and nothing else', () => {
    const jfif = segment(0xe0, [74, 70, 73, 70, 0])
    const table = segment(0xdb, Array(70).fill(3))
    const picture = [...segment(0xda, [1, 2]), 9, 9, 0xff, 0, 0xff, 0xe1, 0, 9, 0xff, 0xd9]
    const file = [0xff, 0xd8, ...jfif, ...segment(0xe1, Array(300).fill(7)), ...segment(0xe2, [1, 2, 3]), ...table, ...segment(0xfe, [65]), ...picture]
    expect([...plainJpeg(new Uint8Array(file))]).toEqual([0xff, 0xd8, ...jfif, ...table, ...picture])
    expect(() => plainJpeg(new Uint8Array([1, 2, 3]))).toThrow()
  })
})

describe('the photo', () => {
  it('always fills the square', () => {
    expect(cropOf(4000, 3000, { x: 0.5, y: 0.5, zoom: 1 })).toEqual({ x: 500, y: 0, side: 3000 })
    expect(cropOf(4000, 3000, { x: 1, y: 0, zoom: 2 })).toEqual({ x: 2500, y: 0, side: 1500 })
  })
  it('settings from elsewhere are made safe', () => {
    expect(normalizeDesign({ source: 'photo', art: 'nope', zoom: 99, x: NaN, font: 'evil', seed: -4 })).toEqual({ source: 'photo', art: 'hills', look: 'dots', layout: 'poster', palette: 'riff', font: 'shrikhand', seed: 0, x: 0.5, y: 0.5, zoom: 4 })
  })
})
