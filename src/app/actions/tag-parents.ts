'use server'

import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import { EDITOR_ROLES, PRIVILEGED_ROLES } from '@/lib/auth/permissions'
import { withAuth } from '@/lib/auth/withAuth'
import { fromJson } from '@/lib/supabase/casts'
import type { ActiveContext } from '@/lib/supabase/membership'

// Equipo padre (opción A). Toda escritura va por la RPC set_tag_parents, que valida (mismo proyecto, sin ciclos,
// 4 niveles), comprueba el rol y audita en la misma transacción. Un tag: Líder en adelante. Lote: Propietario,
// Administrador y Arquitecto, y nunca pisa lo ya decidido.

type RpcResult = { updated: number; skipped: number; failed: { tag_id: string; tag?: string; code: string }[] }
const CHUNK = 500
const KEYS: Record<string, 'cycle' | 'tooDeep' | 'otherProject'> = {
  tag_parent_cycle: 'cycle', tag_parent_too_deep: 'tooDeep', tag_parent_other_project: 'otherProject',
}

function save(supabase: ActiveContext['supabase'], projectId: string, items: { tag_id: string; parent_id: string | null }[], source: 'manual' | 'service', onlyUndecided: boolean) {
  return supabase.rpc('set_tag_parents', { p_project_id: projectId, p_items: items, p_source: source, p_only_undecided: onlyUndecided })
}

/** `parentId` null = «sin equipo» (queda decidido y no se vuelve a proponer). */
export const setTagParent = withAuth(
  { role: EDITOR_ROLES, guards: [
    { resource: 'project', field: 'projectId' },
    { resource: 'tag', field: 'tagId', scopeField: 'projectId' },
  ] },
  async (ctx, input: { projectId: string; tagId: string; parentId: string | null }): Promise<{ error?: string }> => {
    const t = await getTranslations('ActionErrors')
    const { data, error } = await save(ctx.supabase, input.projectId, [{ tag_id: input.tagId, parent_id: input.parentId }], 'manual', false)
    if (error) return { error: error.message }
    const [fail] = fromJson<RpcResult>(data).failed
    if (fail) return { error: t(`tagParents.${KEYS[fail.code] ?? 'notFound'}`) }
    revalidatePath(`/projects/${input.projectId}/tags`, 'layout')
    return {}
  },
)

export const acceptTagParents = withAuth(
  { role: PRIVILEGED_ROLES, guards: [{ resource: 'project', field: 'projectId' }] },
  async (
    ctx,
    input: { projectId: string; items: { tagId: string; parentId: string | null }[] },
  ): Promise<{ error?: string; updated?: number; skipped?: number; failed?: { tag: string; reason: string }[] }> => {
    const t = await getTranslations('ActionErrors')
    const items = [...new Map(input.items.map(i => [i.tagId, { tag_id: i.tagId, parent_id: i.parentId }])).values()]
    let updated = 0, skipped = 0
    const failed: { tag: string; reason: string }[] = []
    let stopped: string | undefined
    for (let i = 0; i < items.length; i += CHUNK) {
      const { data, error } = await save(ctx.supabase, input.projectId, items.slice(i, i + CHUNK), 'service', true)
      if (error) { stopped = error.message; break }
      const r = fromJson<RpcResult>(data)
      updated += r.updated; skipped += r.skipped
      failed.push(...r.failed.map(f => ({ tag: f.tag ?? f.tag_id, reason: t(`tagParents.${KEYS[f.code] ?? 'notFound'}`) })))
    }
    if (updated) {
      revalidatePath(`/projects/${input.projectId}/tags`, 'layout')
      revalidatePath(`/projects/${input.projectId}/engineering`)
    }
    return { error: stopped, updated, skipped, failed }
  },
)
