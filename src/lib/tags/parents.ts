// Equipo padre de un tag (opción A, aprobada 2026-12-22). Puro: lee las citas de «Servicio» y arma el árbol de la ficha.
// El padre solo informa: no mueve subsistemas ni cambia ITR, certificados o liberaciones.
import { normalizeTag } from '@/lib/ce/import'
import { expandTagCell } from '@/lib/import/tag-shape'

/** single = un solo tag citado que existe · several = varios, elige la persona · missing = cita algo que no está cargado. */
export const PARENT_CLASSES = ['single', 'several', 'missing', 'none'] as const
export type ParentClass = (typeof PARENT_CLASSES)[number]

export type ParentCandidate = { id: string; tag_number: string; description: string | null; subsystem_id: string }
export type PendingTag = ParentCandidate & { service: string | null }
export type ParentProposal = { tag: PendingTag; kind: ParentClass; candidates: ParentCandidate[]; missing: string[] }

// Tag en medio de una frase: «P-762005B», «SEP-762101C/D», «P-762402 A/B», «TK-762501/02», «PR01-UPS-AC-01».
// «Y/O» después de un tag no son las letras Y y O.
const CITATION = /(?<![A-Z0-9-])[A-Z][A-Z0-9]{0,7}(?:[-.][A-Z0-9]{1,10})+(?:\s(?!Y\/O)[A-Z](?=\/[A-Z](?![A-Z0-9])))?(?:\s?\/\s?(?:[A-Z]|\d{1,8})(?![A-Z0-9]))*/g

/** Números de tag citados en el texto, en orden y sin repetir. «CL-3» o «On-Off» no cuentan (menos de 3 dígitos). */
export function citedTags(text: string | null | undefined): string[] {
  const found = [...(text ?? '').toUpperCase().matchAll(CITATION)].map(m => m[0]).filter(c => (c.match(/\d/g) ?? []).length >= 3)
  return [...new Set(found.flatMap(expandTagCell))]
}

/** Claves (= tags.tag_key) que hay que buscar para clasificar estos tags. */
export function citedKeys(tags: readonly { service: string | null }[]): string[] {
  return [...new Set(tags.flatMap(t => citedTags(t.service).map(normalizeTag)))]
}

export function proposeParents(pending: readonly PendingTag[], known: readonly ParentCandidate[]): ParentProposal[] {
  const byKey = new Map<string, ParentCandidate[]>()
  for (const k of known) {
    const key = normalizeTag(k.tag_number)
    byKey.set(key, [...(byKey.get(key) ?? []), k])
  }
  return pending.map(tag => {
    const cited = citedTags(tag.service).filter(c => normalizeTag(c) !== normalizeTag(tag.tag_number))
    const candidates = [...new Map(cited.flatMap(c => byKey.get(normalizeTag(c)) ?? []).filter(c => c.id !== tag.id).map(c => [c.id, c])).values()]
    const missing = cited.filter(c => !byKey.has(normalizeTag(c)))
    const kind: ParentClass = candidates.length === 1 ? 'single' : candidates.length ? 'several' : missing.length ? 'missing' : 'none'
    return { tag, kind, candidates, missing }
  })
}

export type FamilyRow = {
  tag_id: string; parent_id: string | null; level: number; tag_number: string; description: string | null
  itr_total: number; itr_approved: number; punch_a_open: number
}

/** Salida de la RPC tag_family → cadena de padres (el más alto primero), componentes en orden de árbol y totales del conjunto. */
export function splitFamily(rows: readonly FamilyRow[]) {
  const children = new Map<string, FamilyRow[]>()
  for (const r of rows) if (r.level > 0 && r.parent_id) children.set(r.parent_id, [...(children.get(r.parent_id) ?? []), r])
  const components: FamilyRow[] = []
  const walk = (id: string) => {
    for (const c of (children.get(id) ?? []).sort((a, b) => a.tag_number.localeCompare(b.tag_number))) { components.push(c); walk(c.tag_id) }
  }
  const self = rows.find(r => r.level === 0)
  if (self) walk(self.tag_id)
  const all = self ? [self, ...components] : components
  const sum = (f: (r: FamilyRow) => number) => all.reduce((n, r) => n + f(r), 0)
  return {
    ancestors: rows.filter(r => r.level < 0).sort((a, b) => a.level - b.level),
    components,
    totals: { itrTotal: sum(r => r.itr_total), itrApproved: sum(r => r.itr_approved), punchA: sum(r => r.punch_a_open) },
  }
}
