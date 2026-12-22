import { describe, expect, it } from 'vitest'
import { cableConductors, cableDescription, documentFromFile, fieldEnd, parseCableSheet, splitCables } from './cable-parse'

const power = [
  ['LISTADO DE CABLES'],
  ['TAG DEL CABLE', 'DESDE', 'HASTA', 'DESCRIPCIÓN DEL CIRCUITO', 'TENSIÓN NOMINAL DEL EQUIPO (V)', 'TIPO DE CABLE', 'LONGITUD CIRCUITO EN BANDEJA (m)', 'LONGITUD CIRCUITO TOTAL (m)', 'CONDUIT', '', 'RUTA DEL CIRCUITO', 'OBSERVACIONES'],
  ['', '', '', '', '', '', '', '', 'Φ (in)', 'TIPO'],
  ['CIRCUITOS DE 34500 Vac'],
  ['P1-ROOM 1', 'PORTICO', 'SWG A', 'ACOMETIDA', '34500', '2x[ 3x(1 x 4/0 AWG)]+ 2x(1G x 2 AWG)', '1', '71', '6', 'PVC-80', 'C1', ''],
  ['P1-ROOM 1', 'PORTICO', 'SWG B', 'ACOMETIDA', '34500', '2x[ 3x(1 x 4/0 AWG)]+ 2x(1G x 2 AWG)', '1', '71', '6', 'PVC-80', 'C2', ''],
  ['P2P-100A', 'CCM-1', 'P-100A', 'BOMBA A', '480', '1x( 3 x 8 AWG + 1G x 10 AWG)', '56', '60', '1 1/2', 'IMC', 'C3', ''],
  ['P2P-100A', 'CCM-1', 'P-100A', 'BOMBA A', '480', '1x( 3 x 8 AWG + 1G x 10 AWG)', '56', '60', '1 1/2', 'IMC', 'C3', ''],
  ['HOLD2', 'UPS-1', 'HOLD', 'PAQUETE', '120', '1x(7x14AWG)', '', '30', '', '', '', ''],
  ['C-SW-1', 'SW-1', 'SW-2', 'COMUNICACIONES', 'N/A', 'INS1', '', '32', '1', 'IMC', '', 'VER NOTA 7'],
  ['C-SW-2', 'SW-1', 'SW-3', 'COMUNICACIONES', 'N/A', 'INS2', '', '225', '1', 'IMC', '', ''],
  ['NOTAS'],
  ['INS 1', 'Cable de Comunicación, UTP Categoría 6a, 4 Pares Trenzados, Haz de 7 hilos'],
  ['INS 2', 'Fibra Óptica multimodo, 6 fibras, sin armadura'],
  ['6. Se deberán confirmar las potencias.'],
  ['1. ABC-ELE-PL-101', '', 'Diagrama unifilar'],
]
const signals = [
  ['Tag del cable', 'Desde', 'Hasta', 'Tipo de Señal', 'Voltaje / Señal', 'Tamaño del cable', 'TOTAL', 'Longitud total del cable (m) +20%', 'Ruta (Bandejas y/o Conduits)', 'Notas'],
  [''],
  ['1-I-LIT-1', 'LIT-1', 'I/O-1', 'AI', '4 - 20 mA', '1 X 2 X 16AWG + SH', '60', '72', 'R', '1'],
  ['2-I-ZSO-1', 'ESDV-1', 'I/O-1', 'DI', '24 Vdc', '2 X 2 X 16AWG + SH', '45', '54', 'R', '1'],
  ['2-I-ZSC-1', 'ESDV-1', 'I/O-1', 'DI', '24 Vdc', '', '45', '54', 'R', '1'],
  ['F-SD-1', 'FACP-1', 'SD-1', 'COM', 'COM', '1 X 2 X 16AWG + SH', '10', '12', 'R', ''],
  ['F-GW-1', 'GW-1', 'GW-2', 'COM', '-', '1 X 2 X 24 AWG + SH', '10', '12', 'R', ''],
  ['F-FO-1', 'GW-1', 'GW-3', 'COM', 'F.O', 'F.O. MULTIMODO 6 FIBRAS', '10', '12', 'R', ''],
  ['TOTAL DE CABLE 1 X 2 X 16AWG', '', '', '', '', '', '900'],
]

describe('parseCableSheet', () => {
  it('lee el listado eléctrico: tensión, longitud total, conduit y leyenda INS', () => {
    const rows = parseCableSheet(power, 'LC')!
    expect(rows).toHaveLength(7)
    expect(rows[0]).toMatchObject({ number: 'P1-ROOM 1', cable_class: 'mv', voltage: '34500 V', conductors: 8, length_m: 71, conduit: '6" PVC-80', row: 5 })
    expect(rows[2]).toMatchObject({ cable_class: 'lv', conductors: 4, conduit: '1 1/2" IMC', description: 'BOMBA A' })
    expect(rows[5]).toMatchObject({ cable_class: 'data', voltage: null, conductors: 8, notes: 'VER NOTA 7' })
    expect(rows[6]).toMatchObject({ cable_class: 'fiber', conductors: 6 })
  })
  it('lee el de instrumentos: longitud con margen, celdas combinadas y bus de datos aparte del lazo de F&G', () => {
    const rows = parseCableSheet(signals, 'CABLES', [{ s: { r: 3, c: 5 }, e: { r: 4, c: 5 } }])!
    expect(rows.map(r => r.cable_class)).toEqual(['instrument', 'instrument', 'instrument', 'instrument', 'data', 'fiber'])
    expect(rows[0]).toMatchObject({ length_m: 72, conductors: 2, signal_type: 'AI', voltage: '4 - 20 mA', description: null })
    expect(rows[2]).toMatchObject({ spec: '2 X 2 X 16AWG + SH', conductors: 4 })
  })
  it('una hoja que no es listado de cables devuelve null', () => {
    expect(parseCableSheet([['TAG', 'DESCRIPCIÓN'], ['P-1', 'Bomba']], 'X')).toBeNull()
  })
})

describe('splitCables', () => {
  it('aparta repetidos distintos y HOLD; una fila idéntica cuenta una vez', () => {
    const r = splitCables(parseCableSheet(power, 'LC')!)
    expect(r.cables.map(c => c.number)).toEqual(['P2P-100A', 'C-SW-1', 'C-SW-2'])
    expect(r.issues.map(i => [i.number, i.reason])).toEqual([['P1-ROOM 1', 'repeated'], ['P1-ROOM 1', 'repeated'], ['HOLD2', 'hold']])
    expect(r.identical).toBe(1)
  })
})

describe('cableConductors', () => {
  it.each([
    ['1x( 1 x 12 AWG + 1N x 12 AWG + 1G x 12 AWG)', 3], ['4x[ 3x(1 x 500 kcmil)]+ 4x(1G x 350 kcmil)', 16], ['1x(9x14 AWG)', 9],
    ['1 X 3 X 14AWG + SH', 3], ['FIBRA ÓPTICA 6 HILOS', 6], ['1x(1 x 1/0 AWG)]+ 1x(1N x 1/0 AWG) 1x(1G x 6 AWG)', 3],
    ['Cable UTP CAT-6', null], [null, null],
  ])('%s = %s', (spec, n) => expect(cableConductors(spec)).toBe(n))
})

describe('ubicación, descripción y documento', () => {
  const a = { id: 'a', subsystem_id: 'sa' }, b = { id: 'b', subsystem_id: 'sb' }
  it('toma el equipo que nombra el cable; si no, el de llegada; si solo hay uno, ese', () => {
    expect(fieldEnd({ number: 'F-B-3-P-100B-FB', from_text: 'P-100B', to_text: 'TMES-1' }, a, b)).toBe(a)
    expect(fieldEnd({ number: 'F-A-5-FD-1', from_text: 'TMES-1', to_text: 'FD-1' }, a, b)).toBe(b)
    expect(fieldEnd({ number: 'X', from_text: 'A-1', to_text: 'B-1' }, a, b)).toBe(b)
    expect(fieldEnd({ number: 'X', from_text: 'A-1', to_text: 'I/O' }, a, null)).toBe(a)
    expect(fieldEnd({ number: 'X', from_text: 'A-1', to_text: 'I/O' }, null, null)).toBeNull()
  })
  it('describe y saca el número de documento', () => {
    expect(cableDescription({ description: null, from_text: 'LIT-1', to_text: null })).toBe('Cable LIT-1 → —')
    expect(documentFromFile('ABC-17004-ELE-LI-103-1 (2).xlsx')).toBe('ABC-17004-ELE-LI-103')
  })
})
