import { describe, expect, it } from 'vitest'
import { parsePitch, songFromText } from '../../core/music'
import type { CatalogEntry } from '../catalogTypes'

const modules = import.meta.glob('./*.ts', { eager: true }) as Record<string, { default: CatalogEntry | CatalogEntry[] }>
const entries: { file: string; e: CatalogEntry }[] = []
for (const [file, mod] of Object.entries(modules)) {
  if (file.includes('.test.')) continue
  const d = mod.default
  for (const e of Array.isArray(d) ? d : [d]) entries.push({ file, e })
}

const parseBars = (text: string) =>
  text.split('|').map((bar) =>
    bar.split(/\s+/).filter(Boolean).map((tok) => {
      const [p, d] = tok.split(':')
      return { pitches: p === 'r' ? [] : p.split('+').map(parsePitch), dur: Number(d ?? 1) }
    }),
  )
const sum = (xs: { dur: number }[]) => xs.reduce((a, x) => a + x.dur, 0)
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

describe('catalog', () => {
  it('has entries with unique ids', () => {
    expect(entries.length).toBeGreaterThanOrEqual(18)
    const ids = entries.map((x) => x.e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  for (const { file, e } of entries) {
    describe(e.id, () => {
      const [num, den] = e.timeSig
      const barLen = (num * 4) / den
      const hands = { right: e.right, left: e.left }

      it('has metadata and at least one hand', () => {
        expect(e.title).toBeTruthy()
        expect(e.key).toBeTruthy()
        expect(e.licence).toBeTruthy()
        expect(e.tempoBpm).toBeGreaterThan(20)
        expect(e.right || e.left).toBeTruthy()
        expect(file.startsWith('./')).toBe(true)
      })

      it('builds a song', () => {
        const song = songFromText({ id: e.id, title: e.title, bpm: e.tempoBpm, timeSig: e.timeSig, right: e.right, left: e.left })
        expect(song.notes.length).toBeGreaterThan(0)
      })

      for (const [name, text] of Object.entries(hands)) {
        if (!text) continue
        it(`${name} hand bars sum to ${barLen} beats and pitches are in range`, () => {
          const bars = parseBars(text)
          bars.forEach((b, i) => expect(sum(b), `${e.id} ${name} bar ${i + 1}`).toBeCloseTo(barLen, 6))
        })
      }

      if (e.right && e.left) {
        it('hands have equal length and LH sits below RH', () => {
          const r = parseBars(e.right!)
          const l = parseBars(e.left!)
          expect(r.length).toBe(l.length)
          expect(sum(r.flat())).toBeCloseTo(sum(l.flat()), 6)
          expect((sum(r.flat()) / barLen) % 1).toBeCloseTo(0, 6)
          const rp = r.flat().flatMap((x) => x.pitches)
          const lp = l.flat().flatMap((x) => x.pitches)
          expect(avg(lp)).toBeLessThan(avg(rp))
        })
      }

      it('pitches between 21 and 108', () => {
        for (const text of [e.right, e.left]) {
          if (!text) continue
          for (const b of parseBars(text)) for (const n of b) for (const p of n.pitches) {
            expect(p).toBeGreaterThanOrEqual(21)
            expect(p).toBeLessThanOrEqual(108)
          }
        }
      })
    })
  }
})
