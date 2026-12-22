'use server'

// Listados de cables → tags de clase «cable» con sus datos (propuesta aprobada por Luis, 2026-12-22). El asistente lee
// el Excel en el navegador (src/lib/import/cable-parse.ts) y manda lotes. Reimportar actualiza sin duplicar y no pisa lo
// corregido a mano; lo que la lista no permite cargar sin adivinar queda en engineering_import_issues.
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import { checkProjectAccess } from '@/lib/auth/access'
import { PRIVILEGED_ROLES } from '@/lib/auth/permissions'
import { withAuth, withAuthOnly } from '@/lib/auth/withAuth'
import { normalizeTag } from '@/lib/ce/import'
import { EQUIPMENT_TYPE_DEFAULTS } from '@/lib/equipment-types'
import { accessError } from '@/lib/i18n/action-errors'
import type { BatchErrors } from '@/lib/import/batches'
import { CABLE_CLASSES, CABLE_TYPE_CODES, cableDescription, fieldEnd, type CableClass, type CableIssue, type CableRow, type EndTag } from '@/lib/import/cable-parse'
import { DEFAULT_AREA, DEFAULT_SUBSYSTEM, DEFAULT_SYSTEM, upsertHierarchy } from '@/lib/import/hierarchy'
import { createAdminClient, emitImportSummary } from '@/lib/supabase/admin'
import type { Json, Tables, TablesInsert } from '@/types/supabase.generated'

type Admin = ReturnType<typeof createAdminClient>
const CHUNK = 200
const MAX_ROWS = 1000

const text = (max: number) => z.string().max(max).nullable()
const Row = z.object({
  number: z.string().trim().min(1).max(120), cable_class: z.enum(CABLE_CLASSES),
  from_text: text(300), to_text: text(300), description: text(1000), spec: text(500),
  conductors: z.number().int().positive().max(100000).nullable(), voltage: text(60), signal_type: text(40),
  length_m: z.number().min(0).max(1e6).nullable(), conduit: text(120), route: text(4000), notes: text(1000),
  row: z.number().int().min(0), sheet: z.string().max(200),
})
const Input = z.object({ doc: z.string().trim().min(1).max(200), rows: z.array(Row).max(MAX_ROWS) })
const Issue = z.object({ number: z.string().trim().min(1).max(120), reason: z.enum(['repeated', 'hold']), row: Row })

export type CableImportResult = {
  created: number; updated: number; unchanged: number
  /** Cables nuevos o reubicados que toman el sistema de un extremo / que quedan en el sistema general. */
  placed: number; inGeneral: number
  /** Extremos (de dos por cable) que ya existen como equipo. */
  linkedEnds: number
  /** Tipos de cable que faltaban en el catálogo de la org y se crean. */
  newTypes: number
  errors: BatchErrors; warnings: string[]
  /** Números que ya son otra cosa en el proyecto. */
  conflicts: number
}

/** Campos que la lista trae y una persona puede corregir en la ficha. */
const FIELDS = ['from_text', 'to_text', 'spec', 'conductors', 'voltage', 'length_m', 'conduit', 'route', 'notes'] as const
type CableTable = Tables<'tag_cables'>
type Existing = { id: string; tag_number: string; kind: string; description: string; discipline_id: string; subsystem_id: string; equipment_type_id: string | null; tag_cables: CableTable | null }
type Plan = {
  row: CableRow; index: number; isNew: boolean
  tag: TablesInsert<'tags'>; cable: Omit<TablesInsert<'tag_cables'>, 'tag_id'>
  tagChanged: boolean; cableChanged: boolean; fallback: boolean; placed: boolean; links: number
}

async function inChunks<T>(values: string[], load: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < values.length; i += CHUNK) {
    const { data, error } = await load(values.slice(i, i + CHUNK))
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
  }
  return out
}

/** Común a la vista previa y a la importación: no escribe nada. */
async function prepare(admin: Admin, orgId: string, projectId: string, doc: string, rows: CableRow[]) {
  const [{ data: disciplines, error: dErr }, { data: types, error: tErr }, { data: general, error: gErr }] = await Promise.all([
    admin.from('disciplines').select('id, code').eq('org_id', orgId),
    admin.from('equipment_types').select('id, code').eq('org_id', orgId).in('code', Object.values(CABLE_TYPE_CODES)),
    admin.from('subsystems').select('id').eq('project_id', projectId).eq('code', DEFAULT_SUBSYSTEM).maybeSingle(),
  ])
  const err = dErr ?? tErr ?? gErr
  if (err) throw new Error(err.message)
  const disc = new Map((disciplines ?? []).map(d => [d.code.toUpperCase(), d.id]))
  const typeId = new Map((types ?? []).map(t => [t.code, t.id]))
  // Fibra y datos son de Telecomunicaciones; si la org no la tiene, van con la disciplina de la lista.
  const disciplineFor = (r: CableRow) => {
    const own = r.signal_type ? 'INST' : 'ELEC'
    const order = r.cable_class === 'mv' || r.cable_class === 'lv' ? ['ELEC'] : r.cable_class === 'instrument' ? ['INST', 'ELEC'] : ['TELE', own, 'INST', 'ELEC']
    return order.map(c => disc.get(c)).find(Boolean)
  }

  const numbers = rows.map(r => r.number)
  const existing = new Map((await inChunks<Existing>(numbers, c => admin.from('tags') // bounded: un número por fila del lote (CHUNK)
    .select('id, tag_number, kind, description, discipline_id, subsystem_id, equipment_type_id, tag_cables!tag_cables_tag_id_fkey(*)')
    .eq('project_id', projectId).in('tag_number', c))).map(e => [e.tag_number, e]))

  // Texto que vale: el de la lista, salvo lo corregido a mano.
  const keep = (r: CableRow, old: CableTable | null | undefined) => {
    const v = Object.fromEntries(FIELDS.map(f => [f, old?.manual_fields.includes(f) ? old[f] : r[f]])) as Pick<CableRow, (typeof FIELDS)[number]>
    return v
  }
  const values = rows.map(r => keep(r, existing.get(r.number)?.tag_cables))
  const keys = [...new Set(values.flatMap(v => [v.from_text, v.to_text]).filter((v): v is string => !!v).map(normalizeTag).filter(Boolean))]
  const ends = new Map<string, (EndTag & { tag_key: string | null })[]>()
  // bounded: una clave por extremo del lote (CHUNK)
  for (const e of await inChunks(keys, c => admin.from('tags').select('id, subsystem_id, tag_key').eq('project_id', projectId).eq('kind', 'equipment').in('tag_key', c))) {
    ends.set(e.tag_key ?? '', [...(ends.get(e.tag_key ?? '') ?? []), e])
  }
  const end = (v: string | null): EndTag | null => { const hit = v ? ends.get(normalizeTag(v)) : undefined; return hit?.length === 1 ? hit[0] : null }

  // Un cable en el sistema general se reubica cuando aparece su equipo, salvo que ya tenga ITR o punch.
  const movable = [...existing.values()].filter(e => e.kind === 'cable' && e.subsystem_id === general?.id).map(e => e.id)
  const [withItr, withPunch] = await Promise.all([
    inChunks(movable, c => admin.from('itrs').select('tag_id').in('tag_id', c)),
    inChunks(movable, c => admin.from('punches').select('tag_id').in('tag_id', c)),
  ])
  const busy = new Set([...withItr, ...withPunch].map(x => x.tag_id))

  const plans: Plan[] = [], conflicts: CableIssue[] = [], missingDiscipline: number[] = []
  rows.forEach((r, index) => {
    const old = existing.get(r.number)
    const cable = old?.tag_cables
    if (old && old.kind !== 'cable') { conflicts.push({ number: r.number, reason: 'other_kind', row: r }); return }
    const v = values[index]
    // El mismo número en otra lista, con otros extremos = repetido; no se pisa el que ya está.
    if (cable?.source_doc && cable.source_doc !== doc && (cable.from_text !== v.from_text || cable.to_text !== v.to_text)) {
      conflicts.push({ number: r.number, reason: 'repeated', row: r, otherDoc: cable.source_doc }); return
    }
    const disciplineId = old?.discipline_id ?? disciplineFor(r)
    if (!disciplineId) { missingDiscipline.push(index); return }
    const from = end(v.from_text), to = end(v.to_text)
    const place = fieldEnd({ number: r.number, ...v }, from, to)
    const generated = cableDescription({ ...v, description: r.description })
    const type = typeId.get(CABLE_TYPE_CODES[r.cable_class]) ?? null
    // El tipo se actualiza solo si lo puso la importación (era el de la clase anterior) o estaba vacío.
    const oldType = old?.equipment_type_id ?? null
    const typeIsOurs = !oldType || (cable && typeId.get(CABLE_TYPE_CODES[cable.cable_class as CableClass]) === oldType)
    const stays = old && (old.subsystem_id !== general?.id || busy.has(old.id) || !place)
    const tag = {
      project_id: projectId, tag_number: r.number, kind: 'cable', discipline_id: disciplineId,
      subsystem_id: stays ? old.subsystem_id : place?.subsystem_id ?? '',
      equipment_type_id: typeIsOurs ? type ?? oldType : oldType,
      description: !old || old.description === cable?.source_description ? generated : old.description,
    }
    const next = {
      project_id: projectId, cable_class: r.cable_class, ...v, from_tag_id: from?.id ?? null, to_tag_id: to?.id ?? null,
      signal_type: r.signal_type, source_doc: doc, source_description: generated, manual_fields: cable?.manual_fields ?? [],
    }
    plans.push({
      row: r, index, isNew: !old, tag, cable: next, links: (from ? 1 : 0) + (to ? 1 : 0),
      fallback: !tag.subsystem_id || tag.subsystem_id === general?.id, placed: !!place && !stays,
      tagChanged: !old || (['subsystem_id', 'equipment_type_id', 'description'] as const).some(k => old[k] !== tag[k]),
      cableChanged: !cable || (Object.keys(next) as (keyof typeof next)[]).some(k => k !== 'manual_fields' && cable[k] !== next[k]),
    })
  })
  const newTypes = [...new Set(rows.map(r => CABLE_TYPE_CODES[r.cable_class]))].filter(c => !typeId.has(c))
  return { plans, conflicts, missingDiscipline, newTypes }
}

async function summarize(p: Awaited<ReturnType<typeof prepare>>): Promise<CableImportResult> {
  const t = await getTranslations('ActionErrors')
  // Con el tipo por crear, un cable que hoy no lo tiene cuenta como cambio.
  const changed = (x: Plan) => x.tagChanged || x.cableChanged || p.newTypes.includes(CABLE_TYPE_CODES[x.row.cable_class])
  const old = p.plans.filter(x => !x.isNew)
  return {
    created: p.plans.length - old.length, updated: old.filter(changed).length, unchanged: old.filter(x => !changed(x)).length,
    placed: p.plans.filter(x => x.placed).length, inGeneral: p.plans.filter(x => x.fallback).length,
    linkedEnds: p.plans.reduce((a, x) => a + x.links, 0), newTypes: p.newTypes.length,
    conflicts: p.conflicts.length, warnings: [],
    errors: p.missingDiscipline.map(i => ({ row: i, tag: '', reason: t('importCables.noDiscipline') })),
  }
}

const issueRow = (projectId: string, doc: string, i: CableIssue): TablesInsert<'engineering_import_issues'> => ({
  project_id: projectId, kind: 'cable', source_doc: doc, number: i.number, reason: i.reason, row_no: i.row.row,
  detail: { ...i.row, ...(i.otherDoc ? { other_doc: i.otherDoc } : {}) } as Json,
})

export const previewCableImport = withAuthOnly(
  { role: PRIVILEGED_ROLES },
  async (ctx, projectId: string, input: { doc: string; rows: CableRow[] }): Promise<{ error?: string; result?: CableImportResult }> => {
    const t = await getTranslations('ActionErrors')
    const parsed = Input.safeParse(input)
    if (!parsed.success) return { error: t('importCables.invalid') }
    const access = await checkProjectAccess(ctx.supabase, ctx.orgId, projectId)
    if (!access.ok) return { error: await accessError(access) }
    try { return { result: await summarize(await prepare(createAdminClient(), ctx.orgId, projectId, parsed.data.doc, parsed.data.rows)) } }
    catch (e) { return { error: e instanceof Error ? e.message : String(e) } }
  },
)

/** Lo que la lista no permite cargar: reemplaza lo que dejó una importación anterior del mismo documento. */
export const saveCableIssues = withAuthOnly(
  { role: PRIVILEGED_ROLES },
  async (ctx, projectId: string, doc: string, issues: CableIssue[]): Promise<{ error?: string }> => {
    const t = await getTranslations('ActionErrors')
    const parsed = z.object({ doc: Input.shape.doc, issues: z.array(Issue).max(MAX_ROWS) }).safeParse({ doc, issues })
    if (!parsed.success) return { error: t('importCables.invalid') }
    const access = await checkProjectAccess(ctx.supabase, ctx.orgId, projectId)
    if (!access.ok) return { error: await accessError(access) }
    const admin = createAdminClient({ bulk: 'cables' })
    const { error } = await admin.from('engineering_import_issues').delete()
      .eq('project_id', projectId).eq('kind', 'cable').eq('source_doc', parsed.data.doc)
    if (error) return { error: error.message }
    if (parsed.data.issues.length) {
      const { error: insErr } = await admin.from('engineering_import_issues').insert(parsed.data.issues.map(i => issueRow(projectId, parsed.data.doc, i)))
      if (insErr) return { error: insErr.message }
    }
    revalidatePath(`/projects/${projectId}/engineering`, 'layout')
    return {}
  },
)

export const importCables = withAuthOnly(
  { role: PRIVILEGED_ROLES },
  async (ctx, projectId: string, input: { doc: string; rows: CableRow[] }): Promise<{ error?: string; result?: CableImportResult }> => {
    const t = await getTranslations('ActionErrors')
    const parsed = Input.safeParse(input)
    if (!parsed.success) return { error: t('importCables.invalid') }
    const access = await checkProjectAccess(ctx.supabase, ctx.orgId, projectId)
    if (!access.ok) return { error: await accessError(access) }
    const { doc, rows } = parsed.data
    const admin = createAdminClient({ bulk: 'cables' })
    try {
      let prep = await prepare(admin, ctx.orgId, projectId, doc, rows)
      const result = await summarize(prep)
      if (prep.newTypes.length) {
        const defaults = EQUIPMENT_TYPE_DEFAULTS.filter(d => prep.newTypes.includes(d.code))
        const { error } = await admin.from('equipment_types')
          .upsert(defaults.map(d => ({ org_id: ctx.orgId, code: d.code, name: d.name, category: d.category })), { onConflict: 'org_id,code', ignoreDuplicates: true })
        if (error) return { error: error.message }
        prep = await prepare(admin, ctx.orgId, projectId, doc, rows)
      }
      if (prep.plans.some(p => !p.tag.subsystem_id)) {
        const hier = await upsertHierarchy(admin, projectId, [{ area_code: DEFAULT_AREA, system_code: DEFAULT_SYSTEM, subsystem_code: DEFAULT_SUBSYSTEM }])
        if ('error' in hier) return { error: hier.error }
        const id = hier.subsystemIdMap.get(DEFAULT_SUBSYSTEM)
        if (!id) return { error: t('importCables.noSubsystem') }
        for (const p of prep.plans) p.tag.subsystem_id ||= id
      }
      if (prep.conflicts.length) {
        const { error } = await admin.from('engineering_import_issues').insert(prep.conflicts.map(i => issueRow(projectId, doc, i)))
        if (error) return { error: error.message }
      }
      const todo = prep.plans.filter(p => p.tagChanged || p.cableChanged)
      for (let i = 0; i < todo.length; i += CHUNK) {
        const chunk = todo.slice(i, i + CHUNK)
        const { data: saved, error } = await admin.from('tags')
          .upsert(chunk.map(p => p.tag), { onConflict: 'project_id,tag_number' }).select('id, tag_number')
        if (error) return { error: error.message }
        const ids = new Map((saved ?? []).map(s => [s.tag_number, s.id]))
        const { error: cErr } = await admin.from('tag_cables')
          .upsert(chunk.map(p => ({ ...p.cable, tag_id: ids.get(p.row.number) ?? '' })), { onConflict: 'tag_id' })
        if (cErr) return { error: cErr.message }
      }
      if (todo.length) {
        await emitImportSummary(admin, {
          orgId: ctx.orgId, projectId, actorId: ctx.userId, kind: 'cables',
          counts: { imported: result.created, updated: result.updated, skipped: result.conflicts + result.errors.length },
        })
      }
      revalidatePath(`/projects/${projectId}/tags`, 'layout')
      revalidatePath(`/projects/${projectId}/engineering`, 'layout')
      return { result }
    } catch (e) { return { error: e instanceof Error ? e.message : String(e) } }
  },
)

const Changes = z.object({
  from_text: text(300), to_text: text(300), spec: text(500), conductors: z.number().int().positive().max(100000).nullable(),
  voltage: text(60), length_m: z.number().min(0).max(1e6).nullable(), conduit: text(120), route: text(4000), notes: text(1000),
}).partial().strict()
export type CableChanges = z.infer<typeof Changes>

/** Corregir los datos del cable en su ficha; lo cambiado no lo pisa una importación posterior. */
export const updateTagCable = withAuth(
  { role: PRIVILEGED_ROLES, guards: [{ resource: 'project', field: 'projectId' }, { resource: 'tag', field: 'tagId', scopeField: 'projectId' }] },
  async (ctx, input: { projectId: string; tagId: string; changes: CableChanges }): Promise<{ error?: string }> => {
    const t = await getTranslations('ActionErrors')
    const parsed = Changes.safeParse(input.changes)
    if (!parsed.success || !Object.keys(parsed.data).length) return { error: t('importCables.invalid') }
    const { error } = await ctx.supabase.rpc('update_tag_cable', { p_tag_id: input.tagId, p_changes: parsed.data })
    if (error) return { error: error.message }
    revalidatePath(`/projects/${input.projectId}/tags/${input.tagId}`)
    return {}
  },
)
