import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { requireDbEnv } from './env'

/** Cables como tags (migración 20270108120000): clase solo por importación, datos del mismo proyecto, corrección a mano
 *  marcada y auditada, foto en la firma, y que no enseñen prefijos ni cuenten en la cobertura del P&ID. */
requireDbEnv(['TEST_SUPABASE_SERVICE_ROLE_KEY', 'TEST_PROJECT_A_ID', 'TEST_USER_B_EMAIL', 'TEST_USER_B_PASSWORD',
  'TEST_ROLE_ARCHITECT_EMAIL', 'TEST_ROLE_ARCHITECT_PASSWORD', 'TEST_ROLE_LEADER_EMAIL', 'TEST_ROLE_LEADER_PASSWORD'])
const env = process.env
const pid = env.TEST_PROJECT_A_ID!
const opts = { auth: { persistSession: false } }
const admin = createClient(env.TEST_SUPABASE_URL!, env.TEST_SUPABASE_SERVICE_ROLE_KEY!, opts)
const run = crypto.randomUUID().slice(0, 6).toUpperCase()
const ids: Record<string, string> = {}
let architect: SupabaseClient, leader: SupabaseClient, outsider: SupabaseClient
let base: { subsystem_id: string; discipline_id: string }

async function login(email: string, password: string) {
  const c = createClient(env.TEST_SUPABASE_URL!, env.TEST_SUPABASE_ANON_KEY!, opts)
  const { error } = await c.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`login ${email}: ${error.message}`)
  return c
}
async function tag(key: string, tag_number: string, kind: string) {
  const { data, error } = await admin.from('tags').insert({ ...base, project_id: pid, tag_number, description: key, kind }).select('id').single()
  if (error) throw new Error(error.message)
  ids[key] = data.id
}
const cable = async () => (await admin.from('tag_cables').select('*').eq('tag_id', ids.cable).single()).data

describe('cables como tags', () => {
  beforeAll(async () => {
    architect = await login(env.TEST_ROLE_ARCHITECT_EMAIL!, env.TEST_ROLE_ARCHITECT_PASSWORD!)
    leader = await login(env.TEST_ROLE_LEADER_EMAIL!, env.TEST_ROLE_LEADER_PASSWORD!)
    outsider = await login(env.TEST_USER_B_EMAIL!, env.TEST_USER_B_PASSWORD!)
    const { data, error } = await admin.from('tags').select('subsystem_id, discipline_id').eq('project_id', pid).limit(1).single()
    if (error) throw new Error(error.message)
    base = data
    await tag('motor', `QX${run}-100/A`, 'equipment')
    await tag('cable', `ZQ${run}-CB 1`, 'cable')
    const { error: cErr } = await admin.from('tag_cables').insert({ tag_id: ids.cable, project_id: pid, cable_class: 'lv', from_text: 'CCM', to_text: 'P-X', length_m: 60, conductors: 4 })
    if (cErr) throw new Error(cErr.message)
  }, 30_000)
  afterAll(async () => { await admin.from('tags').delete().in('id', Object.values(ids)) })

  it('un usuario no fija la clase ni escribe datos de cable por REST', async () => {
    const { error } = await architect.from('tags').update({ kind: 'cable' }).eq('id', ids.motor)
    expect(error?.message).toContain('tag_kind_import_only')
    const ins = await architect.from('tags').insert({ ...base, project_id: pid, tag_number: `N${run}`, description: 'x', kind: 'line' })
    expect(ins.error?.message).toContain('tag_kind_import_only')
    expect((await architect.from('tag_cables').update({ spec: 'x' }).eq('tag_id', ids.cable)).error?.code).toBe('42501')
    expect((await architect.from('engineering_import_issues').insert({ project_id: pid, kind: 'cable', source_doc: 'd', number: 'n', reason: 'hold' })).error?.code).toBe('42501')
  })

  it('los datos son de un tag de clase cable y los extremos, del mismo proyecto', async () => {
    const wrong = await admin.from('tag_cables').insert({ tag_id: ids.motor, project_id: pid, cable_class: 'lv' })
    expect(wrong.error?.message).toContain('tag_cable_not_a_cable')
    const { data: other } = await admin.from('tags').select('id').neq('project_id', pid).limit(1).single()
    expect((await admin.from('tag_cables').update({ to_tag_id: other!.id }).eq('tag_id', ids.cable)).error?.message).toContain('tag_cable_other_project')
  })

  it('corregir a mano enlaza el extremo, marca el campo y queda auditado; Líder y ajeno no', async () => {
    for (const c of [leader, outsider]) expect((await c.rpc('update_tag_cable', { p_tag_id: ids.cable, p_changes: { spec: 'x' } })).error?.code).toBe('42501')
    expect((await outsider.from('tag_cables').select('tag_id').eq('tag_id', ids.cable)).data).toEqual([])
    const { error } = await architect.rpc('update_tag_cable', { p_tag_id: ids.cable, p_changes: { to_text: `qx${run}-100 a`, length_m: 72.5 } })
    expect(error).toBeNull()
    expect(await cable()).toMatchObject({ to_tag_id: ids.motor, length_m: 72.5, from_text: 'CCM', manual_fields: ['length_m', 'to_text'] })
    const { data: log } = await admin.from('activity_log').select('payload').eq('entity_id', ids.cable).eq('action', 'tag.cable_updated').single()
    expect(log?.payload).toMatchObject({ before: { to_text: 'P-X', length_m: 60 } })
    expect((await architect.rpc('update_tag_cable', { p_tag_id: ids.cable, p_changes: { project_id: pid } })).error?.message).toContain('invalid_changes')
    expect((await architect.rpc('update_tag_cable', { p_tag_id: ids.cable, p_changes: {} })).error?.message).toContain('invalid_changes')
  })

  it('la foto de la firma lleva los datos del cable y la de un equipo no', async () => {
    const snap = async (id: string) => (await admin.rpc('itr_tag_snapshot', { p_tag_id: id })).data
    expect(await snap(ids.cable)).toMatchObject({ cable_from: 'CCM', cable_length_m: 72.5, cable_conductors: 4 })
    expect(await snap(ids.motor)).not.toHaveProperty('cable_from')
  })

  it('no enseña su prefijo ni sale en «Sin tipo»; los conteos por clase cuadran', async () => {
    const { data } = await architect.rpc('tag_type_groups', { p_project_id: pid })
    const prefixes = (data.groups as { prefix: string }[]).map(g => g.prefix)
    expect(prefixes).toContain(`QX${/^[A-Z]*/.exec(run)![0]}`)
    expect(prefixes.some(p => p.startsWith('ZQ'))).toBe(false)
    const count = async (kind?: string) => ((await architect.rpc('tag_discipline_counts', { p_project_id: pid, p_kind: kind })).data as { n: number }[]).reduce((a, r) => a + Number(r.n), 0)
    expect(await count()).toBe((await count('equipment')) + (await count('cable')) + (await count('line')))
    const { data: cov } = await architect.rpc('compute_project_pid_coverage', { p_project_id: pid })
    expect((cov as { tags_total?: number; tag_count?: number }[]).length).toBeGreaterThan(0)
  })
})
