// Listados de cables (eléctricos, instrumentos, F&G) → filas de cable. Puro: el asistente lo corre en el navegador.
// Cada formato pone las columnas en otro sitio: se ubican por el título. Lo que la lista no permite cargar sin adivinar
// (un número en dos rutas distintas, un «HOLD») sale en `issues`, nunca con un sufijo inventado.
import { normalizeTag } from '@/lib/ce/import'

export const CABLE_CLASSES = ['mv', 'lv', 'instrument', 'fiber', 'data'] as const
export type CableClass = (typeof CABLE_CLASSES)[number]

/** Tipo de equipo (catálogo estándar) de cada clase. */
export const CABLE_TYPE_CODES: Record<CableClass, string> = { mv: 'CBL-MT', lv: 'CBL-BT', instrument: 'CBL-INS', fiber: 'CBL-FO', data: 'CBL-DAT' }

export type CableRow = {
  number: string
  cable_class: CableClass
  from_text: string | null
  to_text: string | null
  /** Descripción del circuito; null = la lista no la trae. */
  description: string | null
  spec: string | null
  conductors: number | null
  voltage: string | null
  signal_type: string | null
  length_m: number | null
  conduit: string | null
  route: string | null
  notes: string | null
  /** Fila del Excel (1 = primera). */
  row: number
  sheet: string
}
export type CableIssueReason = 'repeated' | 'hold' | 'other_kind'
export type CableIssue = { number: string; reason: CableIssueReason; row: CableRow; otherDoc?: string }
type Merge = { s: { r: number; c: number }; e: { r: number; c: number } }

const COLUMNS = {
  number: /^tag del cable/i,
  from_text: /^desde/i,
  to_text: /^hasta/i,
  description: /^descripci/i,
  signal_type: /^tipo de se[nñ]al/i,
  voltage: /^(tensi[oó]n|voltaje)/i,
  spec: /^(tipo de cable|cable|tama[nñ]o del cable)$/i,
  conduit: /^conduit$/i,
  route: /^ruta/i,
  notes: /^(observaciones|notas)/i,
} as const
type ColumnKey = keyof typeof COLUMNS

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()
/** Vacío, «-» o «N/A» = la lista no da el dato. */
const value = (v: string) => (!v || /^(-+|n\/?a\.?)$/i.test(v) ? null : v)

/** Conductores del cable, tierra incluida: «2x[ 3x(1 x 4/0 AWG)]+ 2x(1G x 2 AWG)» = 8; «1 X 2 X 16AWG + SH» = 2. */
export function cableConductors(spec: string | null): number | null {
  if (!spec) return null
  const pairs = /(\d+)\s*(?:pares|pr)\b/i.exec(spec)
  if (pairs) return Number(pairs[1]) * 2
  // Después de los pares: «4 Pares…, haz de 7 hilos» habla del hilo de cobre.
  const strands = /(\d+)\s*(FIBRAS|HILOS)/i.exec(spec)
  if (strands) return Number(strands[1])
  // Sin los calibres queda la cuenta: números, «x», «+» y paréntesis. La pantalla (SH) no es un conductor.
  const expr = spec.toUpperCase()
    .replace(/X\s*[\d/]+\s*(AWG|KCMIL|MCM)/g, '#')
    .replace(/\+\s*SH\b.*$/, '')
  if (!expr.includes('#')) return null
  const tokens = expr.match(/\d+|[X+()[\]]/g) ?? []
  let i = 0
  const sum = (): number => {
    let total = 0
    while (i < tokens.length && !/[)\]]/.test(tokens[i])) {
      if (tokens[i] === '+') { i++; continue }
      total += product()
    }
    return total
  }
  const product = (): number => {
    let n = 1
    for (;;) {
      const tk = tokens[i]
      if (tk === '(' || tk === '[') { i++; n *= sum(); i++ }
      else if (tk && /^\d+$/.test(tk)) { i++; n *= Number(tk) }
      else { i++; return n }
      if (tokens[i] !== 'X') return n
      i++
    }
  }
  let total = 0
  while (i < tokens.length) { total += sum(); i++ }
  return total > 0 ? total : null
}

function classify(spec: string, volts: number | null, signal: string | null, hasSignalColumn: boolean): CableClass {
  if (/FIBRA|\bF\.?\s?O\b/i.test(spec)) return 'fiber'
  if (/\bUTP\b|\bCAT[- ]?\d|CATEGOR[IÍ]A \d|RS-?485|ETHERNET/i.test(spec)) return 'data'
  // Comunicaciones en par delgado (≥ 20 AWG) = bus de datos; el lazo de F&G es COM en 16 AWG y se prueba como instrumentación.
  if (signal === 'COM' && /\b2\d\s*AWG/i.test(spec)) return 'data'
  if (hasSignalColumn) return 'instrument'
  return volts !== null && volts >= 1000 ? 'mv' : 'lv'
}

const toNumber = (v: string): number | null => {
  const n = Number(v.replace(',', '.'))
  return v && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
}

/** Filas de una hoja; null = no es un listado de cables. */
export function parseCableSheet(raw: readonly (readonly unknown[])[], sheet: string, merges: readonly Merge[] = []): CableRow[] | null {
  const rows = raw.map(r => r.map(clean))
  const head = rows.findIndex(r => r.some(v => COLUMNS.number.test(v)) && r.some(v => COLUMNS.from_text.test(v)))
  if (head < 0) return null
  // Celdas combinadas en vertical (tres cables de una ESDV con un solo tipo de cable): el valor vale para todas.
  for (const m of merges) {
    if (m.s.r <= head || m.e.r === m.s.r) continue
    for (let r = m.s.r + 1; r <= m.e.r; r++) if (rows[r]) rows[r][m.s.c] = rows[m.s.r]?.[m.s.c] ?? ''
  }
  const header = rows[head]
  const col = {} as Record<ColumnKey, number>
  for (const k of Object.keys(COLUMNS) as ColumnKey[]) col[k] = header.findIndex(v => COLUMNS[k].test(v))
  // Longitud: la total con el 20 % de margen si la lista la trae (es la única común a las listas de instrumentos).
  const lengths = header.map((v, i) => ({ v, i })).filter(x => /total/i.test(x.v))
  const lengthCol = (lengths.find(x => /20\s*%/.test(x.v)) ?? lengths[0])?.i ?? -1
  const at = (r: string[], k: ColumnKey) => (col[k] < 0 ? '' : r[col[k]] ?? '')

  // «INS1» se explica al pie de la lista: «INS 1  Cable de Comunicación, UTP Categoría 6a, 4 Pares…».
  const legend = new Map<string, string>()
  for (const r of rows.slice(head + 1)) {
    if (/^INS\s?\d+$/i.test(at(r, 'number'))) legend.set(at(r, 'number').replace(/\s/g, '').toUpperCase(), r.filter(Boolean).slice(1).join(' '))
  }

  const out: CableRow[] = []
  // Las notas y los documentos de referencia van al final, con texto en las mismas columnas.
  const end = rows.findIndex((r, i) => i > head && /^notas?:?$/i.test(at(r, 'number')))
  rows.slice(head + 1, end < 0 ? undefined : end).forEach((r, i) => {
    const number = at(r, 'number')
    const from = value(at(r, 'from_text')), to = value(at(r, 'to_text'))
    if (!number || (!from && !to)) return // títulos de sección, totales y notas
    const code = at(r, 'spec')
    const meaning = legend.get(code.replace(/\s/g, '').toUpperCase())
    const full = meaning ? `${code} ${meaning}` : code
    const rawVoltage = at(r, 'voltage')
    const volts = toNumber(rawVoltage)
    const signal = value(at(r, 'signal_type'))?.toUpperCase() ?? null
    const conduit = [at(r, 'conduit'), col.conduit >= 0 && !header[col.conduit + 1] ? r[col.conduit + 1] ?? '' : ''].filter(Boolean)
    out.push({
      number, from_text: from, to_text: to,
      cable_class: classify(full, volts, signal, col.signal_type >= 0),
      description: value(at(r, 'description')),
      spec: value(meaning ? `${code} · ${meaning.split(',').slice(0, 3).join(',')}` : code),
      conductors: cableConductors(full),
      voltage: volts !== null ? `${volts} V` : value(rawVoltage),
      signal_type: signal,
      length_m: lengthCol >= 0 ? toNumber(r[lengthCol] ?? '') : null,
      conduit: conduit.length ? conduit.map((v, k) => (k === 0 && /^[\d/ ]+$/.test(v) ? `${v}"` : v)).join(' ') : null,
      route: value(at(r, 'route')), notes: value(at(r, 'notes')),
      row: head + 2 + i, sheet,
    })
  })
  return out
}

const sameCable = (a: CableRow, b: CableRow) =>
  (['from_text', 'to_text', 'description', 'spec', 'route', 'length_m'] as const).every(k => a[k] === b[k])

/** Separa lo que se puede cargar de lo que hay que preguntar. Una fila repetida idéntica cuenta una vez. */
export function splitCables(rows: readonly CableRow[]): { cables: CableRow[]; issues: CableIssue[]; identical: number } {
  const byNumber = new Map<string, CableRow[]>()
  for (const r of rows) byNumber.set(r.number.toUpperCase(), [...(byNumber.get(r.number.toUpperCase()) ?? []), r])
  const cables: CableRow[] = [], issues: CableIssue[] = []
  let identical = 0
  for (const group of byNumber.values()) {
    if (/HOLD/i.test(group[0].number)) { issues.push(...group.map(row => ({ number: row.number, reason: 'hold' as const, row }))); continue }
    const distinct = group.filter((r, i) => group.findIndex(x => sameCable(x, r)) === i)
    if (distinct.length > 1) { issues.push(...distinct.map(row => ({ number: row.number, reason: 'repeated' as const, row }))); continue }
    identical += group.length - 1
    cables.push(group[0])
  }
  return { cables, issues, identical }
}

/** Descripción del tag: la del circuito, o «Cable DESDE → HASTA». */
export function cableDescription(r: Pick<CableRow, 'description' | 'from_text' | 'to_text'>): string {
  return r.description ?? `Cable ${r.from_text ?? '—'} → ${r.to_text ?? '—'}`
}

export type EndTag = { id: string; subsystem_id: string }
/**
 * Extremo que da la ubicación: el equipo de campo. Si los dos existen, el que el número del cable nombra
 * («1-I-A-5-LIT-7621001», «P608P-762402D»); si no, el de llegada (la carga).
 */
export function fieldEnd(r: Pick<CableRow, 'number' | 'from_text' | 'to_text'>, from: EndTag | null, to: EndTag | null): EndTag | null {
  if (!from || !to) return to ?? from
  const n = normalizeTag(r.number)
  const named = (text: string | null) => !!text && n.includes(normalizeTag(text))
  return named(r.from_text) && !named(r.to_text) ? from : to
}

/** Número de documento desde el nombre del archivo: sin extensión, copia «(1)» ni revisión final. */
export function documentFromFile(name: string): string {
  return name.replace(/\.[a-z]+$/i, '').replace(/\s*\(\d+\)$/, '').replace(/-\d{1,2}$/, '').trim()
}
