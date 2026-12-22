'use client'

import type { Enums } from '@/types/supabase.generated'
import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { bulkUpdateTagStatus } from '@/app/actions/bulk'
import { Pagination } from '@/components/ui'
import { useUrlFilters } from '@/lib/list/useUrlFilters'
import { alpha, ink } from '@/lib/theme'
import type { TagDisciplineCount } from '@/lib/list/tag-query'
import { TAG_KINDS, type TagKind, type TagKindFilter } from '@/lib/list/tag-view'

type Discipline = { id: string; code: string; name: string; color: string }
type Area       = { id: string; code: string; name: string }
type System     = { id: string; code: string; name: string; areas: Area }
type Subsystem  = { id: string; code: string; name: string; systems: System; subsystem_id?: string }
type Tag = {
  id: string
  tag_number: string
  description: string
  status: string
  manufacturer: string | null
  model: string | null
  serial_number: string | null
  preservation_required: boolean
  pid_drawing: string | null
  equipment_types?: { code: string; name: string } | null
  disciplines: Discipline
  subsystems: Subsystem
}

const STATUS_COLORS: Record<string, { color: string; bg: string }> = {
  not_started: { color: 'var(--text-muted)',  bg: 'var(--gray-100)' },
  in_progress: { color: 'var(--primary-700)', bg: 'var(--primary-50)' },
  complete:    { color: 'var(--success-700)', bg: 'var(--success-50)' },
  completed:   { color: 'var(--success-700)', bg: 'var(--success-50)' },
  on_hold:     { color: 'var(--warning-700)', bg: 'var(--warning-50)' },
}

const TAG_STATUS_KEYS = ['not_started', 'in_progress', 'complete', 'on_hold'] as const

// Sprint E: página/filtros en la URL; `tags` es solo la página visible.
export default function TagsView({
  projectId,
  tags,
  total,
  page,
  pageSize,
  disciplineCounts,
  kind,
  kindCounts,
  filters,
  subsystemName,
  canEdit,
  pidUrlMap = {},
}: {
  projectId: string
  tags: Tag[]
  total: number
  page: number
  pageSize: number
  disciplineCounts: TagDisciplineCount[]
  kind: TagKindFilter
  kindCounts: Record<TagKind, number>
  filters: { disc: string; q: string; subsystem: string }
  subsystemName: string | null
  canEdit: boolean
  pidUrlMap?: Record<string, string>
}) {
  const t = useTranslations('Tags')
  const router = useRouter()
  const url = useUrlFilters()
  const activeDiscipline = filters.disc || 'ALL'

  const [search, setSearch] = useState(filters.q)
  useEffect(() => {
    const handle = setTimeout(() => { if (search !== filters.q) url.set({ q: search }) }, 350)
    return () => clearTimeout(handle)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo debe disparar cuando cambia lo que escribe el usuario
  }, [search])

  // ── Bulk ─────────────────────────────────────────────────────────────
  const [selected, setSelected]       = useState<Set<string>>(new Set())
  const [bulkStatus, setBulkStatus]   = useState<Enums<'tag_status'> | ''>('')
  const [isPending, startTransition]  = useTransition()
  const [bulkError, setBulkError]     = useState<string | null>(null)

  // Pestañas por disciplina: conteos calculados en SQL (acotados al subsistema si aplica)
  const disciplines = disciplineCounts.map(d => ({ code: d.code, name: d.name, color: d.color, count: d.n }))
  const scopeTotal = disciplineCounts.reduce((a, d) => a + d.n, 0)

  const filtered = tags
  const allFilteredSelected = filtered.length > 0 && filtered.every(t => selected.has(t.id))
  const filteredIds = useMemo(() => new Set(filtered.map(t => t.id)), [filtered])

  const showPid = filtered.some(tag => tag.pid_drawing)

  const activeDisc = activeDiscipline !== 'ALL'
    ? disciplines.find(d => d.code === activeDiscipline)
    : undefined

  // ── Bulk helpers ──────────────────────────────────────────────────────
  function toggleRow(id: string) {
    setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }

  function toggleAll() {
    if (allFilteredSelected) {
      setSelected(prev => { const n = new Set(prev); filteredIds.forEach(id => n.delete(id)); return n })
    } else {
      setSelected(prev => { const n = new Set(prev); filteredIds.forEach(id => n.add(id)); return n })
    }
  }

  function clearSelection() { setSelected(new Set()); setBulkStatus(''); setBulkError(null) }

  function applyBulk() {
    if (!bulkStatus || !selected.size) return
    setBulkError(null)
    startTransition(async () => {
      const res = await bulkUpdateTagStatus([...selected], bulkStatus)
      if (res.error) { setBulkError(res.error); return }
      clearSelection()
      router.refresh()
    })
  }

  const STATUS_LABELS: Record<string, string> = {
    not_started: t('status.not_started'),
    in_progress:  t('status.in_progress'),
    complete:     t('status.complete'),
    completed:    t('status.completed'),
    on_hold:      t('status.on_hold'),
  }

  return (
    <div>
      {/* Clase de tag: solo si el proyecto tiene cables o líneas (con lo que cumple los demás filtros). */}
      {(kind !== 'equipment' || kindCounts.cable + kindCounts.line > 0) && (
        <div role="group" aria-label={t('kind.label')} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
          {([...TAG_KINDS.filter(k => k === kind || k === 'equipment' || kindCounts[k] > 0), 'all'] as TagKindFilter[]).map(k => (
            <button key={k} type="button" aria-pressed={k === kind} onClick={() => url.set({ kind: k === 'equipment' ? null : k, disc: null })}
              style={{
                minHeight: 36, padding: '0 14px', borderRadius: 999, fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
                background: k === kind ? 'var(--primary-50)' : 'var(--card-bg)', color: k === kind ? 'var(--primary-700)' : 'var(--text-secondary)',
                border: `1px solid ${k === kind ? 'var(--primary-200)' : 'var(--border)'}`,
              }}>
              {t(`kind.${k}`)} · {k === 'all' ? kindCounts.equipment + kindCounts.cable + kindCounts.line : kindCounts[k]}
            </button>
          ))}
        </div>
      )}

      {/* Discipline filter tabs + import button */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <FilterTab
            label={t('list.all')}
            count={scopeTotal}
            active={activeDiscipline === 'ALL'}
            color='var(--primary-700)'
            onClick={() => url.set({ disc: null })}
          />
          {disciplines.map(d => (
            <FilterTab
              key={d.code}
              label={`${d.code} — ${d.name}`}
              count={d.count}
              active={activeDiscipline === d.code}
              color={d.color}
              onClick={() => url.set({ disc: d.code })}
            />
          ))}
        </div>

        {canEdit && (
          <Link
            href={
              kind === 'cable' ? `/projects/${projectId}/engineering/cables`
                : activeDiscipline === 'ALL'
                ? `/projects/${projectId}/import`
                : `/projects/${projectId}/import?discipline=${activeDiscipline}`
            }
            style={{
              padding: '8px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 500,
              textDecoration: 'none', whiteSpace: 'nowrap', flexShrink: 0,
              background: activeDisc ? alpha(activeDisc.color, 8) : 'var(--primary-50)',
              color: activeDisc ? activeDisc.color : 'var(--primary-700)',
              border: `1px solid ${activeDisc ? alpha(activeDisc.color, 25) : 'var(--primary-200)'}`,
            }}
          >
            {kind === 'cable' ? t('kind.import') : activeDiscipline !== 'ALL' ? t('list.importDisc', { disc: activeDiscipline }) : t('list.importTags')}
          </Link>
        )}
      </div>

      {/* Search bar */}
      <div style={{ marginBottom: '12px' }}>
        <input
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={t('list.search')}
          aria-label={t('list.search')}
          style={{ width: '280px', maxWidth: '100%', padding: '8px 12px', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '13px', fontFamily: 'inherit', boxSizing: 'border-box' }}
        />
      </div>

      {/* Subsystem banner */}
      {subsystemName && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', marginBottom: '12px', background: 'var(--primary-50)', border: '1px solid var(--primary-200)', borderRadius: '8px', fontSize: '13px', color: 'var(--primary-700)' }}>
          <span>{t('list.filterBanner', { name: subsystemName, count: scopeTotal })}</span>
          <span style={{ display: 'flex', gap: '14px' }}>
            <a href={`/projects/${projectId}/tags/labels?subsystem=${encodeURIComponent(filters.subsystem)}`} target="_blank" rel="noopener"
              style={{ color: 'var(--primary-700)', fontWeight: 600, textDecoration: 'none', fontSize: '12px' }}>
              {t('list.qrLabels')}
            </a>
            <Link href={`/projects/${projectId}/tags`} style={{ color: 'var(--primary-700)', fontWeight: 600, textDecoration: 'none', fontSize: '12px' }}>
              {t('list.clearFilter')}
            </Link>
          </span>
        </div>
      )}

      {/* Bulk toolbar */}
      {selected.size > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '12px 16px', marginBottom: '12px', background: 'var(--sky-50)', border: '1px solid var(--sky-200)', borderRadius: '10px' }}>
          <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--sky-700)', flexShrink: 0 }}>
            {t('list.bulkSelected', { count: selected.size })}
          </span>
          <select
            value={bulkStatus}
            onChange={e => setBulkStatus(e.target.value as Enums<'tag_status'> | '')}
            disabled={isPending}
            style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: '7px', fontSize: '12px', fontFamily: 'inherit', background: 'var(--card-bg)' }}
          >
            <option value="">{t('list.bulkChangeStatus')}</option>
            {TAG_STATUS_KEYS.map(k => (
              <option key={k} value={k}>{STATUS_LABELS[k]}</option>
            ))}
          </select>
          <button
            onClick={applyBulk}
            disabled={!bulkStatus || isPending}
            style={{
              padding: '7px 14px', borderRadius: '7px', fontSize: '12px', fontWeight: 600, border: 'none',
              background: bulkStatus && !isPending ? 'var(--solid-sky-700)' : 'var(--border)',
              color: bulkStatus && !isPending ? '#fff' : 'var(--text-muted)',
              cursor: bulkStatus && !isPending ? 'pointer' : 'default',
            }}
          >
            {t('list.bulkApply')}
          </button>
          <a href={`/projects/${projectId}/tags/labels?ids=${[...selected].slice(0, 400).join(',')}`} target="_blank" rel="noopener"
            style={{ padding: '7px 14px', borderRadius: '7px', fontSize: '12px', fontWeight: 600, border: '1px solid var(--sky-200)', background: 'var(--card-bg)', color: 'var(--sky-700)', textDecoration: 'none' }}>
            {t('list.qrLabels')}
          </a>
          <button
            onClick={clearSelection}
            style={{ marginLeft: 'auto', padding: '7px 12px', borderRadius: '7px', fontSize: '12px', color: 'var(--text-muted)', background: 'var(--card-bg)', border: '1px solid var(--border)', cursor: 'pointer' }}
          >
            {t('list.bulkDeselect')}
          </button>
          {bulkError && (
            <span style={{ fontSize: '12px', color: 'var(--danger-700)', background: 'var(--danger-100)', padding: '4px 10px', borderRadius: '5px' }}>{bulkError}</span>
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '64px', color: 'var(--text-muted)', fontSize: '14px', background: 'var(--card-bg)', borderRadius: '12px', border: '1px solid var(--border)' }}>
          {t('list.emptyDisc')}
        </div>
      ) : (
        <div style={{ background: 'var(--card-bg)', borderRadius: '12px', border: '1px solid var(--border)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--gray-50)', borderBottom: '1px solid var(--border)' }}>
                <th style={{ padding: '10px 16px', width: '36px' }}>
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleAll}
                    aria-label={allFilteredSelected ? t('list.bulkDeselect') : t('list.selectAll')}
                    style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: 'var(--primary-500)' }}
                  />
                </th>
                <Th>{t('list.colIndex')}</Th>
                <Th>{t('list.colTag')}</Th>
                <Th>{t('list.colDescription')}</Th>
                <Th>{t('list.colHierarchy')}</Th>
                {showPid && <Th>{t('list.colPid')}</Th>}
                {kind !== 'cable' && <Th>{t('list.colMaker')}</Th>}
                <Th>{t('list.colStatus')}</Th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((tag, i) => {
                const statusStyle = STATUS_COLORS[tag.status] ?? STATUS_COLORS.not_started
                const statusLabel = STATUS_LABELS[tag.status] ?? tag.status
                const area   = tag.subsystems?.systems?.areas
                const sys    = tag.subsystems?.systems
                const sub    = tag.subsystems
                const hier   = [area?.code, sys?.code, sub?.code].filter(Boolean).join(' › ')
                const d      = tag.disciplines
                const maker  = [tag.manufacturer, tag.model].filter(Boolean).join(' · ')
                const isChecked = selected.has(tag.id)

                return (
                  <tr
                    key={tag.id}
                    onClick={() => router.push(`/projects/${projectId}/tags/${tag.id}`)}
                    style={{ borderBottom: '1px solid var(--gray-100)', transition: 'background 0.1s', cursor: 'pointer', background: isChecked ? 'var(--primary-50)' : 'transparent' }}
                    onMouseEnter={e => { if (!isChecked) e.currentTarget.style.background = '#f8faff' }}
                    onMouseLeave={e => { e.currentTarget.style.background = isChecked ? 'var(--primary-50)' : 'transparent' }}
                  >
                    <td style={{ padding: '12px 16px', width: '36px' }} onClick={e => { e.stopPropagation(); toggleRow(tag.id) }}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleRow(tag.id)}
                        onClick={e => e.stopPropagation()}
                        style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: 'var(--primary-500)' }}
                      />
                    </td>
                    <td style={tdStyle}>
                      <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{(page - 1) * pageSize + i + 1}</span>
                    </td>
                    <td style={tdStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ padding: '2px 7px', borderRadius: '5px', fontSize: '12px', fontWeight: 700, background: alpha(d.color, 9), color: ink(d.color), flexShrink: 0 }}>
                          {d.code}
                        </span>
                        <span style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-strong)', fontFamily: 'ui-monospace, monospace' }}>
                          {tag.tag_number}
                        </span>
                      </div>
                    </td>
                    <td style={tdStyle}>
                      <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>{tag.description || '—'}</span>
                      {tag.equipment_types && (
                        <span title={tag.equipment_types.name} style={{ marginLeft: '6px', padding: '1px 6px', borderRadius: '4px', fontSize: '12px', fontWeight: 600, background: 'var(--gray-100)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                          {tag.equipment_types.name}
                        </span>
                      )}
                    </td>
                    <td style={tdStyle}>
                      <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontFamily: 'ui-monospace, monospace' }}>
                        {hier || '—'}
                      </span>
                    </td>
                    {showPid && (
                      <td style={tdStyle}>
                        {tag.pid_drawing ? (
                          pidUrlMap[tag.pid_drawing] ? (
                            <a
                              href={pidUrlMap[tag.pid_drawing]}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={t('list.openPid')}
                              onClick={e => e.stopPropagation()}
                              style={{ fontSize: '12px', color: 'var(--primary-700)', fontFamily: 'ui-monospace, monospace', background: 'var(--primary-50)', padding: '2px 8px', borderRadius: '5px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            >
                              {tag.pid_drawing}
                              <span style={{ opacity: 0.6, fontSize: '12px' }}>↗</span>
                            </a>
                          ) : (
                            <span style={{ fontSize: '12px', color: 'var(--primary-700)', fontFamily: 'ui-monospace, monospace', background: 'var(--primary-50)', padding: '2px 8px', borderRadius: '5px' }}>
                              {tag.pid_drawing}
                            </span>
                          )
                        ) : (
                          <span style={{ color: 'var(--border)', fontSize: '12px' }}>—</span>
                        )}
                      </td>
                    )}
                    <td style={tdStyle}>
                      <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{maker || '—'}</span>
                    </td>
                    <td style={tdStyle}>
                      <span style={{ padding: '3px 9px', borderRadius: '999px', fontSize: '12px', fontWeight: 500, background: statusStyle.bg, color: ink(statusStyle.color) }}>
                        {statusLabel}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <Pagination page={page} total={total} pageSize={pageSize} onPage={p => url.set({ page: p }, { resetPage: false })} disabled={url.isPending} />
    </div>
  )
}

function FilterTab({ label, count, active, color, onClick }: {
  label: string; count: number; active: boolean; color: string; onClick: () => void
}) {
  return (
    <button onClick={onClick} style={{
      padding: '7px 14px', borderRadius: '8px', border: '1px solid',
      borderColor: active ? color : 'var(--border)',
      background: active ? alpha(color, 8) : 'var(--card-bg)',
      color: active ? color : 'var(--text-muted)',
      fontSize: '13px', fontWeight: active ? 600 : 400,
      cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px',
      transition: 'all 0.15s',
    }}>
      {label}
      <span style={{ padding: '1px 7px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, background: active ? color : 'var(--gray-100)', color: active ? 'var(--on-ink)' : 'var(--text-muted)' }}>
        {count}
      </span>
    </button>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th style={{ padding: '10px 16px', textAlign: 'left', fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>
      {children}
    </th>
  )
}

const tdStyle: React.CSSProperties = { padding: '12px 16px', verticalAlign: 'middle' }
