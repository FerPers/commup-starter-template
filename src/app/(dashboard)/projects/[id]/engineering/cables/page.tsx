import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { denyAccess } from '@/lib/auth/denied'
import { ROLE_TIERS } from '@/lib/constants/roles'
import type { CableRow } from '@/lib/import/cable-parse'
import { fromJson } from '@/lib/supabase/casts'
import { getActiveMembership } from '@/lib/supabase/membership'
import { card, small } from '../../daily/daily-ui'
import ImportCablesWizard from './ImportCablesWizard'

// Listados de cables (eléctricos, instrumentos, F&G): cada cable es un tag (propuesta aprobada por Luis, 2026-12-22).
const SHOWN = 200

export default async function ImportCablesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await getActiveMembership()
  if (!ctx) redirect('/login')
  if (!ROLE_TIERS.privileged.includes(ctx.role)) denyAccess('privileged')
  const t = await getTranslations('CableImport')
  const [{ data: project }, { data: issues, count }] = await Promise.all([
    ctx.supabase.from('projects').select('id, code').eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
    ctx.supabase.from('engineering_import_issues').select('id, source_doc, number, reason, row_no, detail', { count: 'exact' })
      .eq('project_id', id).eq('kind', 'cable').order('source_doc').order('number').order('row_no').limit(SHOWN),
  ])
  if (!project) notFound()

  const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', background: 'var(--gray-50)', whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '8px 10px', borderBottom: '1px solid var(--border)', fontSize: 'var(--text-sm)', verticalAlign: 'top' }
  return (
    <div style={{ padding: 'clamp(12px, 4vw, 32px)', maxWidth: 1200, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <Link href={`/projects/${id}/engineering`} style={{ ...small, textDecoration: 'none' }}>← {project.code} · {t('back')}</Link>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-strong)', margin: '6px 0 0', letterSpacing: '-0.4px' }}>{t('title')}</h1>
        <p style={{ fontSize: 14, color: 'var(--text-muted)', margin: '4px 0 0', maxWidth: 780 }}>{t('intro')}</p>
      </div>

      <ImportCablesWizard projectId={id} />

      {(count ?? 0) > 0 && (
        <section style={{ ...card, padding: 0, overflow: 'hidden' }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', padding: '14px 16px' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-strong)' }}>{t('issues.title', { n: count ?? 0 })}</h2>
              <p style={{ ...small, margin: '2px 0 0' }}>{t('issues.hint')}</p>
            </div>
            <a href={`/projects/${id}/engineering/cables/issues`} style={{ padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, textDecoration: 'none', color: 'var(--primary-700)', border: '1px solid var(--primary-200)', background: 'var(--card-bg)' }}>{t('issues.excel')}</a>
          </div>
          <div style={{ overflow: 'auto', maxHeight: 460 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                {(['number', 'reason', 'from', 'to', 'route', 'doc', 'row'] as const).map(k => <th key={k} style={th}>{t(`col.${k}`)}</th>)}
              </tr></thead>
              <tbody>{(issues ?? []).map(i => {
                const d = fromJson<Partial<CableRow> & { other_doc?: string }>(i.detail)
                return (
                  <tr key={i.id}>
                    <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontWeight: 600, whiteSpace: 'nowrap' }}>{i.number}</td>
                    <td style={{ ...td, minWidth: 160 }}>{d.other_doc ? t('reason.otherDoc', { doc: d.other_doc }) : t(`reason.${i.reason}`)}</td>
                    <td style={td}>{d.from_text ?? '—'}</td>
                    <td style={td}>{d.to_text ?? '—'}</td>
                    <td style={{ ...td, minWidth: 220, color: 'var(--text-secondary)' }}>{d.route && d.route.length > 110 ? `${d.route.slice(0, 110)}…` : d.route ?? '—'}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{i.source_doc}</td>
                    <td style={td}>{i.row_no ?? '—'}</td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
          {(count ?? 0) > SHOWN && <p style={{ ...small, margin: 0, padding: '10px 16px' }}>{t('issues.more', { n: SHOWN })}</p>}
        </section>
      )}
    </div>
  )
}
