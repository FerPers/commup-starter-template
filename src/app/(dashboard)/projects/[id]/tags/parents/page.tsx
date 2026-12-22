import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { ROLE_TIERS } from '@/lib/constants/roles'
import { fetchAllRowsFlagged } from '@/lib/list/fetch-all'
import { getActiveMembership } from '@/lib/supabase/membership'
import { citedKeys, proposeParents, type ParentCandidate } from '@/lib/tags/parents'
import ParentsReviewView, { type ReviewRow } from './ParentsReviewView'

// Revisión en lote del equipo padre (opción A, 2026-12-22): tags con «Servicio» y sin decidir. Las propuestas se
// calculan al leer; aceptar las saca de la lista. Lo ven todos; deciden Propietario, Administrador y Arquitecto.
const MAX_TAGS = 5000
const KEY_CHUNK = 200

export default async function TagParentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await getActiveMembership()
  if (!ctx) redirect('/login')
  const supabase = ctx.supabase
  const [{ data: project }, t] = await Promise.all([
    supabase.from('projects').select('id').eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
    getTranslations('TagParents'),
  ])
  if (!project) notFound()

  const pending = await fetchAllRowsFlagged(() => supabase.from('tags').select('id, tag_number, description, subsystem_id, service')
    .eq('project_id', id).is('parent_source', null).not('service', 'is', null).order('tag_number'), { maxRows: MAX_TAGS })

  const keys = citedKeys(pending.rows)
  const known: ParentCandidate[] = []
  const pages = await Promise.all(Array.from({ length: Math.ceil(keys.length / KEY_CHUNK) }, (_, i) =>
    // bounded: tag_key casi único por proyecto, 200 claves por consulta
    supabase.from('tags').select('id, tag_number, description, subsystem_id').eq('project_id', id).eq('kind', 'equipment').in('tag_key', keys.slice(i * KEY_CHUNK, (i + 1) * KEY_CHUNK)).limit(1000)))
  for (const p of pages) {
    if (p.error) throw new Error(p.error.message)
    known.push(...p.data)
  }

  const proposals = proposeParents(pending.rows, known)
  const subIds = new Set(proposals.flatMap(p => p.candidates.length ? [p.tag.subsystem_id, ...p.candidates.map(c => c.subsystem_id)] : []))
  const { rows: subs } = subIds.size
    ? await fetchAllRowsFlagged(() => supabase.from('subsystems').select('id, code, systems!inner(project_id)').eq('systems.project_id', id).order('code'))
    : { rows: [] }
  const code = new Map(subs.map(s => [s.id, s.code]))
  const rows: ReviewRow[] = proposals.map(p => ({
    id: p.tag.id, tag: p.tag.tag_number, service: p.tag.service ?? '', kind: p.kind, missing: p.missing, subsystem: code.get(p.tag.subsystem_id) ?? '',
    candidates: p.candidates.map(c => ({ id: c.id, tag: c.tag_number, description: c.description ?? '', subsystem: code.get(c.subsystem_id) ?? '' })),
  }))

  return (
    <div style={{ padding: 'clamp(12px, 4vw, 32px)', maxWidth: 1100, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <Link href={`/projects/${id}/tags`} style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textDecoration: 'none' }}>← {t('review.back')}</Link>
        <h1 style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-strong)', letterSpacing: '-0.5px', margin: '6px 0 0' }}>{t('review.title')}</h1>
        <p style={{ margin: '4px 0 0', fontSize: 'var(--text-sm)', color: 'var(--text-muted)', maxWidth: 760 }}>{t('review.subtitle')}</p>
      </div>
      {pending.truncated && <p role="status" style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--warning-800)' }}>{t('review.truncated', { n: MAX_TAGS })}</p>}
      <ParentsReviewView projectId={id} rows={rows} canEdit={ROLE_TIERS.privileged.includes(ctx.role)} />
    </div>
  )
}
