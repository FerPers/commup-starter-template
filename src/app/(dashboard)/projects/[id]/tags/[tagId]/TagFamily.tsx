'use client'

// Equipo padre (opción A): «Pertenece a …» bajo la descripción y tarjeta «Componentes» en el Resumen. Líder en adelante
// lo cambia tag por tag; el lote se acepta en /tags/parents. Solo informa.

import { useEffect, useId, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { setTagParent } from '@/app/actions/tag-parents'
import { searchProjectTags, type TagSearchHit } from '@/app/actions/tag-search'
import type { FamilyRow } from '@/lib/tags/parents'
import { cardStyle, inputStyle, sectionLabel } from './tag-detail-shared'

const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace' }
const btn: React.CSSProperties = { minHeight: 32, padding: '0 12px', background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }
const link: React.CSSProperties = { ...mono, color: 'var(--primary-700)', fontWeight: 600, textDecoration: 'none' }

function useSetParent(projectId: string, onSaved: () => void) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const save = (tagId: string, parentId: string | null) => startTransition(async () => {
    setError(null)
    const res = await setTagParent({ projectId, tagId, parentId })
    if (res.error) { setError(res.error); return }
    onSaved()
    router.refresh()
  })
  return { save, error, isPending }
}

export function TagParentLine({ projectId, tagId, ancestors, decidedNone, canEdit }: {
  projectId: string
  tagId: string
  ancestors: FamilyRow[]
  decidedNone: boolean
  canEdit: boolean
}) {
  const t = useTranslations('TagParents')
  const [open, setOpen] = useState(false)
  const { save, error, isPending } = useSetParent(projectId, () => setOpen(false))
  if (!ancestors.length && !decidedNone && !canEdit) return null

  return (
    <div style={{ marginTop: 8, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px 8px', flexWrap: 'wrap' }}>
        {ancestors.length > 0 ? (
          <span style={{ color: 'var(--text-secondary)' }}>
            {t('belongs')}{' '}
            {ancestors.map((a, i) => (
              <span key={a.tag_id}>{i > 0 && ' › '}<Link href={`/projects/${projectId}/tags/${a.tag_id}`} title={a.description ?? undefined} style={link}>{a.tag_number}</Link></span>
            ))}
          </span>
        ) : <span style={{ color: 'var(--text-muted)' }}>{decidedNone ? t('noneDecided') : t('undecided')}</span>}
        {canEdit && (
          <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} style={btn}>
            {open ? t('cancel') : ancestors.length || decidedNone ? t('change') : t('assign')}
          </button>
        )}
      </div>
      {open && (
        <div style={{ marginTop: 8, maxWidth: 460 }}>
          <TagSearch projectId={projectId} label={t('search')} exclude={[tagId]} disabled={isPending} onPick={id => save(tagId, id)} />
          {!decidedNone && <button type="button" disabled={isPending} onClick={() => save(tagId, null)} style={{ ...btn, marginTop: 8 }}>{t('setNone')}</button>}
        </div>
      )}
      {error && <p role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--danger-700)' }}>{error}</p>}
    </div>
  )
}

export function TagComponents({ projectId, tagId, components, totals, canEdit }: {
  projectId: string
  tagId: string
  components: FamilyRow[]
  totals: { itrTotal: number; itrApproved: number; punchA: number }
  canEdit: boolean
}) {
  const t = useTranslations('TagParents')
  const [open, setOpen] = useState(false)
  const { save, error, isPending } = useSetParent(projectId, () => setOpen(false))
  if (!components.length && !canEdit) return null

  return (
    <section style={{ ...cardStyle, marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ ...sectionLabel, margin: 0 }}>{t('components')}{components.length > 0 && ` · ${components.length}`}</h2>
        <span style={{ flex: 1 }} />
        {components.length > 0 && totals.itrTotal > 0 && <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('total', { approved: totals.itrApproved, total: totals.itrTotal })}</span>}
        {totals.punchA > 0 && components.length > 0 && <PunchA n={totals.punchA} />}
        {canEdit && <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} style={btn}>{open ? t('cancel') : t('add')}</button>}
      </div>
      {open && (
        <div style={{ margin: '10px 0', maxWidth: 460 }}>
          <TagSearch projectId={projectId} label={t('searchComponent')} exclude={[tagId, ...components.map(c => c.tag_id)]} disabled={isPending} onPick={id => save(id, tagId)} />
        </div>
      )}
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--danger-700)' }}>{error}</p>}
      {components.length === 0 ? (
        <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>{t('empty')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
          {components.map((c, i) => (
            <li key={c.tag_id} style={{ display: 'flex', alignItems: 'baseline', gap: '4px 12px', flexWrap: 'wrap', padding: '8px 0', paddingLeft: (c.level - 1) * 20, borderTop: i ? '1px solid var(--gray-100)' : 'none', fontSize: 13 }}>
              <Link href={`/projects/${projectId}/tags/${c.tag_id}`} style={link}>{c.tag_number}</Link>
              <span style={{ flex: '1 1 160px', minWidth: 0, color: 'var(--text-secondary)' }}>{c.description}</span>
              {c.punch_a_open > 0 && <PunchA n={c.punch_a_open} />}
              <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{c.itr_total ? t('itr', { approved: c.itr_approved, total: c.itr_total }) : t('noItr')}</span>
            </li>
          ))}
        </ul>
      )}
      <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>{t('componentsHint')}</p>
    </section>
  )
}

function PunchA({ n }: { n: number }) {
  const t = useTranslations('TagParents')
  return <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', background: 'var(--danger-50)', color: 'var(--danger-700)', border: '1px solid var(--danger-200)' }}>{t('punchA', { n })}</span>
}

function TagSearch({ projectId, label, exclude, disabled, onPick }: {
  projectId: string
  label: string
  exclude: string[]
  disabled: boolean
  onPick: (id: string) => void
}) {
  const t = useTranslations('TagParents')
  const id = useId()
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ q: string; tags: TagSearchHit[]; error?: string } | null>(null)
  const query = q.trim()
  useEffect(() => {
    if (query.length < 2) return
    let alive = true
    const timer = setTimeout(() => {
      void searchProjectTags({ projectId, q: query }).then(res => { if (alive) setFound({ q: query, tags: res.tags ?? [], error: res.error }) })
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [projectId, query])
  const ready = query.length >= 2 && found?.q === query
  const hits = ready ? found.tags.filter(h => !exclude.includes(h.id)).slice(0, 12) : []

  return (
    <div>
      <label htmlFor={id} style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-body)', marginBottom: 4 }}>{label}</label>
      <input id={id} type="search" autoComplete="off" value={q} onChange={e => setQ(e.target.value)} disabled={disabled} style={inputStyle} />
      {query.length >= 2 && (
        <div style={{ marginTop: 4, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)', maxHeight: 260, overflowY: 'auto' }}>
          {hits.map(h => (
            <button key={h.id} type="button" disabled={disabled} onClick={() => onPick(h.id)}
              style={{ display: 'block', width: '100%', minHeight: 40, padding: '6px 10px', textAlign: 'left', background: 'none', border: 'none', borderBottom: '1px solid var(--gray-100)', cursor: 'pointer', fontSize: 13, color: 'var(--text-secondary)', fontFamily: 'inherit' }}>
              <strong style={{ ...mono, color: 'var(--text-strong)' }}>{h.tag_number}</strong> {h.description}
            </button>
          ))}
          {hits.length === 0 && <p role="status" style={{ margin: 0, padding: 10, fontSize: 13, color: 'var(--text-muted)' }}>{!ready ? t('searching') : found.error ?? t('noResults')}</p>}
        </div>
      )}
    </div>
  )
}
