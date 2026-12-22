import { describe, expect, it } from 'vitest'
import { citedTags, proposeParents, splitFamily, type FamilyRow } from './parents'

describe('citedTags (textos reales de «Servicio»)', () => {
  it.each([
    ['Medición de presión en descarga de bomba de despacho P-762005B', ['P-762005B']],
    ['Solenoide de válvula ESDV-7621001', ['ESDV-7621001']],
    ['Alivio en salida de separador SEP-762101A hacia separadores SEP-762101C/D', ['SEP-762101A', 'SEP-762101C', 'SEP-762101D']],
    ['Bombas P-762103A/B y P-762104A/B', ['P-762103A', 'P-762103B', 'P-762104A', 'P-762104B']],
    ['Tanques de lavado TK-762501/02', ['TK-762501', 'TK-762502']],
    ['bombas P-762402 A/B', ['P-762402A', 'P-762402B']],
    ['Controlador UCP.KRCP-11501', ['UCP.KRCP-11501']],
    ['BOMBA P-762005 Y/O TANQUE', ['P-762005']],
    ['EN BOMBA P-762005 A TANQUE', ['P-762005']],
    ['Válvula On-Off en salida D-XXXX hacia CL-3, señal 4-20 mA', []],
    [null, []],
  ])('%s', (text, tags) => { expect(citedTags(text)).toEqual(tags) })
})

describe('proposeParents', () => {
  const c = (id: string, tag_number: string) => ({ id, tag_number, description: null, subsystem_id: 's' })
  const p = (tag_number: string, service: string | null) => ({ ...c(`x-${tag_number}`, tag_number), service })
  const known = [c('1', 'F-762005B'), c('2', 'P-762005B'), c('3', 'FT 10101')]
  const kinds = (service: string | null, tag = 'PIT-1000') => {
    const [r] = proposeParents([p(tag, service)], known)
    return [r.kind, r.candidates.map(x => x.id), r.missing]
  }
  it('clasifica', () => {
    expect(kinds('descarga de P-762005B')).toEqual(['single', ['2'], []])
    expect(kinds('filtro F-762005B en succión de P-762005B')).toEqual(['several', ['1', '2'], []])
    expect(kinds('salida de TK-7621004')).toEqual(['missing', [], ['TK-7621004']])
    expect(kinds('línea de troncal norte')).toEqual(['none', [], []])
  })
  it('un solo citado existe: una coincidencia, y empareja sin mirar guiones ni espacios', () => {
    expect(kinds('P-762005B hacia D-762101A')).toEqual(['single', ['2'], ['D-762101A']])
    expect(kinds('elemento FT-10101')).toEqual(['single', ['3'], []])
  })
  it('un tag no se propone a sí mismo', () => { expect(kinds('bomba P-762005B', 'P-762005B')[0]).toBe('none') })
})

it('splitFamily: cadena de padres, árbol y totales con el propio equipo', () => {
  const r = (tag_id: string, parent_id: string | null, level: number, a: number, t: number, punch = 0): FamilyRow =>
    ({ tag_id, parent_id, level, tag_number: tag_id, description: null, itr_approved: a, itr_total: t, punch_a_open: punch })
  const f = splitFamily([r('P', null, -2, 9, 9), r('Q', 'P', -1, 9, 9), r('SEP', 'Q', 0, 1, 2), r('PIT', 'SEP', 1, 1, 1), r('LIT', 'SEP', 1, 0, 3, 2), r('LY', 'LIT', 2, 0, 1)])
  expect(f.ancestors.map(x => x.tag_id)).toEqual(['P', 'Q'])
  expect(f.components.map(x => x.tag_id)).toEqual(['LIT', 'LY', 'PIT'])
  expect(f.totals).toEqual({ itrTotal: 7, itrApproved: 2, punchA: 2 })
})
