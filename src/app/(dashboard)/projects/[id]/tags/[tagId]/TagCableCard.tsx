'use client'

// Datos del cable en su ficha (sale de los listados de cables). Propietario, Administrador y Arquitecto los corrigen
// aquí; lo corregido queda marcado y una importación posterior no lo pisa.

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { useTranslations } from 'next-intl'
import { updateTagCable, type CableChanges } from '@/app/actions/import-cables'
import type { Tables } from '@/types/supabase.generated'
import { cardStyle, inputStyle, sectionLabel } from './tag-detail-shared'

export type TagCable = Tables<'tag_cables'>
const FIELDS = ['from_text', 'to_text', 'spec', 'conductors', 'voltage', 'length_m', 'conduit', 'route', 'notes'] as const
type Field = (typeof FIELDS)[number]
const NUMERIC: readonly Field[] = ['conductors', 'length_m']
const btn: React.CSSProperties = { minHeight: 34, padding: '0 14px', background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }
const link: React.CSSProperties = { color: 'var(--primary-700)', fontWeight: 600, textDecoration: 'none', fontFamily: 'ui-monospace, monospace' }

export function TagCableCard({ projectId, cable, canEdit }: { projectId: string; cable: TagCable; canEdit: boolean }) {
  const t = useTranslations('TagCable')
  const router = useRouter()
  const uid = useId()
  const [draft, setDraft] = useState<Record<Field, string> | null>(null)
  const [error, setError] = useState('')
  const [saving, start] = useTransition()
  const shown = (f: Field) => (cable[f] === null ? '' : String(cable[f]))

  function save() {
    if (!draft) return
    const changes: Record<string, string | number | null> = {}
    for (const f of FIELDS) {
      const v = draft[f].trim()
      if (v === shown(f)) continue
      if (NUMERIC.includes(f) && v) {
        const n = Number(v.replace(',', '.'))
        if (!Number.isFinite(n) || n < 0 || (f === 'conductors' && (!Number.isInteger(n) || n < 1))) { setError(t('badNumber', { field: t(`field.${f}`) })); return }
        changes[f] = n
      } else changes[f] = v || null
    }
    setError('')
    if (!Object.keys(changes).length) { setDraft(null); return }
    start(async () => {
      const res = await updateTagCable({ projectId, tagId: cable.tag_id, changes: changes as CableChanges })
      if (res.error) { setError(res.error); return }
      setDraft(null)
      router.refresh()
    })
  }

  const display = (f: Field): React.ReactNode => {
    const v = shown(f)
    if (!v) return <span style={{ color: 'var(--text-muted)' }}>—</span>
    const end = f === 'from_text' ? cable.from_tag_id : f === 'to_text' ? cable.to_tag_id : null
    if (end) return <Link href={`/projects/${projectId}/tags/${end}`} style={link}>{v}</Link>
    return f === 'length_m' ? `${v} m` : v
  }

  return (
    <section style={{ ...cardStyle, marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <h2 style={{ ...sectionLabel, margin: 0 }}>{t('title')}</h2>
        <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t(`class.${cable.cable_class}`)}{cable.signal_type ? ` · ${cable.signal_type}` : ''}</span>
        <span style={{ flex: 1 }} />
        {canEdit && !draft && <button type="button" style={btn} onClick={() => setDraft(Object.fromEntries(FIELDS.map(f => [f, shown(f)])) as Record<Field, string>)}>{t('edit')}</button>}
      </div>
      <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px 20px', margin: 0 }}>
        {FIELDS.map(f => (
          <div key={f} style={f === 'route' || f === 'spec' ? { gridColumn: '1 / -1' } : undefined}>
            <dt style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 500 }}>
              {draft ? <label htmlFor={`${uid}-${f}`}>{t(`field.${f}`)}</label> : t(`field.${f}`)}
              {cable.manual_fields.includes(f) && <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 999, background: 'var(--primary-50)', color: 'var(--primary-700)', border: '1px solid var(--primary-200)' }}>{t('manual')}</span>}
            </dt>
            <dd style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--text-strong)', overflowWrap: 'anywhere' }}>
              {draft
                ? <input id={`${uid}-${f}`} style={inputStyle} inputMode={NUMERIC.includes(f) ? 'decimal' : undefined} maxLength={f === 'route' ? 4000 : 300} value={draft[f]} disabled={saving} onChange={e => setDraft({ ...draft, [f]: e.target.value })} />
                : display(f)}
            </dd>
          </div>
        ))}
      </dl>
      {draft && (
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" style={{ ...btn, background: 'var(--primary-600)', color: '#fff', borderColor: 'transparent' }} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
          <button type="button" style={btn} disabled={saving} onClick={() => { setDraft(null); setError('') }}>{t('cancel')}</button>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t('editHint')}</span>
        </div>
      )}
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--danger-700)' }}>{error}</p>}
      {cable.source_doc && <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>{t('source', { doc: cable.source_doc })}</p>}
    </section>
  )
}

export type ConnectedCable = { tag_id: string; tag_number: string; other: string | null }
/** En la ficha de un equipo o instrumento: los cables que llegan o salen de él. */
export function TagCables({ projectId, cables, total }: { projectId: string; cables: ConnectedCable[]; total: number }) {
  const t = useTranslations('TagCable')
  if (!cables.length) return null
  return (
    <section style={{ ...cardStyle, marginBottom: 16 }}>
      <h2 style={{ ...sectionLabel, margin: '0 0 8px' }}>{t('connected', { n: total })}</h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '6px 20px' }}>
        {cables.map(c => (
          <li key={c.tag_id} style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            <Link href={`/projects/${projectId}/tags/${c.tag_id}`} style={link}>{c.tag_number}</Link>{c.other ? ` · ${c.other}` : ''}
          </li>
        ))}
      </ul>
      {total > cables.length && <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>{t('more', { n: total - cables.length })}</p>}
    </section>
  )
}
