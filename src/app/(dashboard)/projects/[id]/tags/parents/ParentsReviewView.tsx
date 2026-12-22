'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { acceptTagParents } from '@/app/actions/tag-parents'
import { PARENT_CLASSES, type ParentClass } from '@/lib/tags/parents'

type Candidate = { id: string; tag: string; description: string; subsystem: string }
export type ReviewRow = { id: string; tag: string; service: string; kind: ParentClass; missing: string[]; subsystem: string; candidates: Candidate[] }

const PAGE = 50
const NONE = 'none'
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontWeight: 600 }
const btn: React.CSSProperties = { minHeight: 40, padding: '0 14px', borderRadius: 8, fontSize: 'var(--text-sm)', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: 'var(--card-bg)', color: 'var(--text-strong)', border: '1px solid var(--border)' }

export default function ParentsReviewView({ projectId, rows, canEdit }: { projectId: string; rows: ReviewRow[]; canEdit: boolean }) {
  const t = useTranslations('TagParents.review')
  const router = useRouter()
  const count = (k: ParentClass) => rows.filter(r => r.kind === k).length
  const [picked, setPicked] = useState<ParentClass | null>(null)
  const kind = picked ?? PARENT_CLASSES.find(k => count(k) > 0) ?? 'single'
  const [shown, setShown] = useState(PAGE)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [result, setResult] = useState<Awaited<ReturnType<typeof acceptTagParents>> | null>(null)
  const [isPending, startTransition] = useTransition()

  const list = rows.filter(r => r.kind === kind)
  const visible = list.slice(0, shown)
  // Lo que se guardaría: undefined = todavía falta elegir (cita varios).
  const targetOf = (r: ReviewRow): string | null | undefined => {
    if (r.kind === 'missing' || r.kind === 'none') return null
    const c = choice[r.id] ?? (r.kind === 'single' ? r.candidates[0].id : '')
    return c === '' ? undefined : c === NONE ? null : c
  }
  const selectable = list.filter(r => targetOf(r) !== undefined)
  const chosen = selectable.filter(r => selected.has(r.id))

  const toggle = (id: string, on: boolean) => setSelected(s => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n })
  const choose = (id: string, value: string) => { setChoice(c => ({ ...c, [id]: value })); toggle(id, value !== '') }
  const show = (k: ParentClass) => { setPicked(k); setShown(PAGE); setSelected(new Set()); setResult(null) }

  const accept = () => startTransition(async () => {
    const res = await acceptTagParents({ projectId, items: chosen.map(r => ({ tagId: r.id, parentId: targetOf(r) ?? null })) })
    setResult(res)
    setSelected(new Set())
    router.refresh()
  })

  const status = result && (
    <div role="status" style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
      {result.updated !== undefined && <span style={{ color: 'var(--success-700)', fontWeight: 600 }}>{t('done', { n: result.updated })}</span>}
      {!!result.skipped && <span> {t('skipped', { n: result.skipped })}</span>}
      {result.error && <p style={{ margin: '4px 0 0', color: 'var(--danger-700)' }}>{result.error}</p>}
      {!!result.failed?.length && (
        <div style={{ color: 'var(--danger-700)' }}>{t('failed')}
          <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{result.failed.map(f => <li key={f.tag}>{f.tag}: {f.reason}</li>)}</ul>
        </div>
      )}
    </div>
  )

  if (rows.length === 0) return <>{status}<p style={{ margin: 0, padding: '24px 16px', background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: 12, color: 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>{t('emptyAll')}</p></>

  return (
    <>
      <div role="group" aria-label={t('groups')} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {PARENT_CLASSES.map(k => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => show(k)}
            style={{ ...btn, borderRadius: 999, ...(kind === k ? { background: 'var(--primary-50)', color: 'var(--primary-700)', border: '1px solid var(--primary-200)' } : {}) }}>
            {t(`kind.${k}`)} · {count(k)}
          </button>
        ))}
      </div>
      <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>{t(`hint.${kind}`)}{!canEdit && ` ${t('readOnly')}`}</p>
      {status}

      {list.length === 0 ? <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>{t('emptyKind')}</p> : (
        <div style={{ background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: 12 }}>
          {canEdit && (
            <div style={{ position: 'sticky', top: 0, zIndex: 1, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px', background: 'var(--card-bg)', borderBottom: '1px solid var(--border)', borderRadius: '12px 12px 0 0' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-sm)', color: 'var(--text-body)' }}>
                <input type="checkbox" disabled={isPending || !selectable.length} checked={selectable.length > 0 && chosen.length === selectable.length}
                  onChange={e => setSelected(new Set(e.target.checked ? selectable.map(r => r.id) : []))} />
                {t('selectAll', { n: selectable.length })}
              </label>
              <span style={{ flex: 1 }} />
              <button type="button" onClick={accept} disabled={isPending || !chosen.length}
                style={{ ...btn, background: 'var(--primary-600)', color: '#fff', border: '1px solid var(--primary-600)', opacity: isPending || !chosen.length ? 0.55 : 1 }}>
                {isPending ? t('saving') : t(kind === 'single' || kind === 'several' ? 'accept' : 'markNone', { n: chosen.length })}
              </button>
            </div>
          )}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {visible.map((r, i) => {
              const target = targetOf(r)
              const parent = r.candidates.find(c => c.id === target)
              return (
                <li key={r.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 14px', borderTop: i ? '1px solid var(--gray-100)' : 'none' }}>
                  {canEdit && <input type="checkbox" aria-label={t('select', { tag: r.tag })} disabled={isPending || target === undefined} checked={target !== undefined && selected.has(r.id)} onChange={e => toggle(r.id, e.target.checked)} style={{ marginTop: 4 }} />}
                  <div style={{ flex: 1, minWidth: 0, fontSize: 'var(--text-sm)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px 8px', flexWrap: 'wrap' }}>
                      <Link href={`/projects/${projectId}/tags/${r.id}`} style={{ ...mono, color: 'var(--primary-700)', textDecoration: 'none' }}>{r.tag}</Link>
                      {r.kind === 'single' && <><span aria-hidden="true">→</span><strong style={{ ...mono, color: 'var(--text-strong)' }}>{r.candidates[0].tag}</strong><span style={{ color: 'var(--text-muted)' }}>{r.candidates[0].description}</span></>}
                      {r.kind === 'several' && (
                        <><span aria-hidden="true">→</span>
                          <select aria-label={t('parentOf', { tag: r.tag })} disabled={!canEdit || isPending} value={choice[r.id] ?? ''} onChange={e => choose(r.id, e.target.value)}
                            style={{ minHeight: 34, maxWidth: '100%', padding: '0 8px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 'var(--text-sm)', background: 'var(--card-bg)', color: 'var(--text-strong)', fontFamily: 'inherit' }}>
                            <option value="">{t('choose')}</option>
                            {r.candidates.map(c => <option key={c.id} value={c.id}>{c.tag} · {c.description}</option>)}
                            <option value={NONE}>{t('noEquipment')}</option>
                          </select></>
                      )}
                    </div>
                    <p style={{ margin: '2px 0 0', color: 'var(--text-secondary)' }}>{r.service}</p>
                    {r.missing.length > 0 && <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>{t('notLoaded', { list: r.missing.join(', ') })}</p>}
                    {parent && parent.subsystem !== r.subsystem && <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--warning-800)' }}>⚠ {t('otherSubsystem', { a: r.subsystem, b: parent.subsystem })}</p>}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {list.length > shown && <button type="button" onClick={() => setShown(s => s + PAGE)} style={{ ...btn, alignSelf: 'center' }}>{t('more', { n: list.length - shown })}</button>}
    </>
  )
}
