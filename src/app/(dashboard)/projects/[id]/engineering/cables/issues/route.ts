import { getTranslations } from 'next-intl/server'
import { ROLE_TIERS } from '@/lib/constants/roles'
import { buildDailyWorkbook } from '@/lib/excel/daily'
import type { CableRow } from '@/lib/import/cable-parse'
import { fetchAllRows } from '@/lib/list/fetch-all'
import { fromJson } from '@/lib/supabase/casts'
import { getActiveMembership } from '@/lib/supabase/membership'

export const dynamic = 'force-dynamic'

// Excel para el TQ: los cables que la lista no permite cargar, con sus datos lado a lado para que ingeniería los corrija.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getActiveMembership()
  if (!ctx) return new Response('Unauthorized', { status: 401 })
  if (!ROLE_TIERS.privileged.includes(ctx.role)) return new Response('Forbidden', { status: 403 })
  const { id } = await params
  const { data: project } = await ctx.supabase.from('projects').select('id, code').eq('id', id).eq('org_id', ctx.orgId).maybeSingle()
  if (!project) return new Response('Project not found', { status: 404 })
  const [rows, t] = await Promise.all([
    fetchAllRows(() => ctx.supabase.from('engineering_import_issues').select('id, source_doc, number, reason, row_no, detail')
      .eq('project_id', id).eq('kind', 'cable').order('source_doc').order('number').order('row_no')),
    getTranslations('CableImport'),
  ])
  const bytes = buildDailyWorkbook([{
    name: t('issues.sheet'),
    headers: [...(['doc', 'sheet', 'row', 'number', 'reason', 'from', 'to', 'description', 'spec', 'voltage', 'length', 'route', 'notes'] as const).map(k => t(`col.${k}`)), t('col.answer')],
    rows: rows.map(i => {
      const d = fromJson<Partial<CableRow> & { other_doc?: string }>(i.detail)
      return [i.source_doc, d.sheet ?? '', i.row_no, i.number, d.other_doc ? t('reason.otherDoc', { doc: d.other_doc }) : t(`reason.${i.reason}`),
        d.from_text ?? '', d.to_text ?? '', d.description ?? '', d.spec ?? '', d.voltage ?? '', d.length_m ?? null, d.route ?? '', d.notes ?? '', '']
    }),
  }])
  return new Response(bytes as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="cables-por-resolver-${project.code}.xlsx"`,
    },
  })
}
