import { describe, it, expect } from 'vitest'
import { parseProperties } from '../src/shared/properties'

describe('parseProperties', () => {
  it('reads values, inline lists and block lists', () => {
    expect(parseProperties('tipo: esame\nfonte: "Eserciziario p. 93"\ntags: [es1, es2]\naliases:\n  - Uno\n  - "Due"')).toEqual([
      { key: 'tipo', values: ['esame'], list: false },
      { key: 'fonte', values: ['Eserciziario p. 93'], list: false },
      { key: 'tags', values: ['es1', 'es2'], list: true },
      { key: 'aliases', values: ['Uno', 'Due'], list: true },
    ])
  })
  it('gives up on YAML it would show wrongly', () => {
    expect(parseProperties('a:\n  b: 1')).toBeNull()
    expect(parseProperties('text: |\n  multi')).toBeNull()
    expect(parseProperties('- orphan')).toBeNull()
    expect(parseProperties('')).toBeNull()
  })
})
