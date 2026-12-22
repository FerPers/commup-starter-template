/**
 * N2c («Maquetas N2», decisiones de Luis 2026-10-21): «Tags y equipos» tiene tres modos en `?view=`:
 * Lista (por defecto), Árbol (el antiguo Explorador) y Tarjetas (el antiguo Digital Twin).
 * Al cambiar de modo se conservan los filtros que los modos comparten (búsqueda, sistema, subsistema).
 */
export const TAG_VIEWS = ['list', 'tree', 'cards'] as const
export type TagView = (typeof TAG_VIEWS)[number]

export function parseTagView(v: string | string[] | undefined | null): TagView {
  const s = Array.isArray(v) ? v[0] : v
  return s && (TAG_VIEWS as readonly string[]).includes(s) ? (s as TagView) : 'list'
}

/**
 * Clase de tag: equipo o instrumento, cable, línea. La lista y las tarjetas abren en «Equipos e instrumentos» para que
 * los cables no la tapen (decisión de Luis, 2026-12-22); `?kind=all` muestra todo.
 */
export const TAG_KINDS = ['equipment', 'cable', 'line'] as const
export type TagKind = (typeof TAG_KINDS)[number]
export type TagKindFilter = TagKind | 'all'

export function parseTagKind(v: string | string[] | undefined | null): TagKindFilter {
  const s = Array.isArray(v) ? v[0] : v
  return s === 'all' || (TAG_KINDS as readonly string[]).includes(s ?? '') ? (s as TagKindFilter) : 'equipment'
}

const SHARED = ['q', 'subsystem', 'system', 'kind'] as const

/** Query string del modo `view` conservando los filtros compartidos de `current`. */
export function tagViewQuery(current: URLSearchParams, view: TagView): string {
  const next = new URLSearchParams()
  if (view !== 'list') next.set('view', view)
  for (const k of SHARED) {
    const v = current.get(k)
    if (v) next.set(k, v)
  }
  const qs = next.toString()
  return qs ? `?${qs}` : ''
}
