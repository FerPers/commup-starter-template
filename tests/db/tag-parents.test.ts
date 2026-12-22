import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { requireDbEnv } from './env'

/** Equipo padre (migración 20270107120000): reglas del guard, permisos por rol, lote que no pisa lo decidido y que
 *  cambiarlo no ensucia liberaciones ni requisitos. */
requireDbEnv(['TEST_SUPABASE_SERVICE_ROLE_KEY', 'TEST_PROJECT_A_ID', 'TEST_USER_B_EMAIL', 'TEST_USER_B_PASSWORD',
  'TEST_ROLE_ARCHITECT_EMAIL', 'TEST_ROLE_ARCHITECT_PASSWORD', 'TEST_ROLE_LEADER_EMAIL', 'TEST_ROLE_LEADER_PASSWORD', 'TEST_ROLE_INSPECTOR_EMAIL', 'TEST_ROLE_INSPECTOR_PASSWORD'])
const env = process.env
const pid = env.TEST_PROJECT_A_ID!
const opts = { auth: { persistSession: false } }
const admin = createClient(env.TEST_SUPABASE_URL!, env.TEST_SUPABASE_SERVICE_ROLE_KEY!, opts)
const ids: string[] = []
let architect: SupabaseClient, leader: SupabaseClient, inspector: SupabaseClient, outsider: SupabaseClient
let base: { subsystem_id: string; discipline_id: string }

async function login(email: string, password: string) {
  const c = createClient(env.TEST_SUPABASE_URL!, env.TEST_SUPABASE_ANON_KEY!, opts)
  const { error } = await c.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`login ${email}: ${error.message}`)
  return c
}
async function tags(n: number) {
  const run = crypto.randomUUID().slice(0, 8)
  const { data, error } = await admin.from('tags').insert(Array.from({ length: n }, (_, i) => ({ ...base, project_id: pid, tag_number: `PAR-${run}-${String(i).padStart(3, '0')}`, description: 'padre' })))
    .select('id, tag_number').order('tag_number')
  if (error) throw new Error(error.message)
  ids.push(...data.map(t => t.id))
  return data.map(t => t.id as string)
}
const set = (c: SupabaseClient, items: [string, string | null][], source = 'manual', only = false) =>
  c.rpc('set_tag_parents', { p_project_id: pid, p_items: items.map(([tag_id, parent_id]) => ({ tag_id, parent_id })), p_source: source, p_only_undecided: only })
const row = async (id: string) => (await admin.from('tags').select('parent_tag_id, parent_source').eq('id', id).single()).data

describe('equipo padre', () => {
  beforeAll(async () => {
    architect = await login(env.TEST_ROLE_ARCHITECT_EMAIL!, env.TEST_ROLE_ARCHITECT_PASSWORD!)
    leader = await login(env.TEST_ROLE_LEADER_EMAIL!, env.TEST_ROLE_LEADER_PASSWORD!)
    inspector = await login(env.TEST_ROLE_INSPECTOR_EMAIL!, env.TEST_ROLE_INSPECTOR_PASSWORD!)
    outsider = await login(env.TEST_USER_B_EMAIL!, env.TEST_USER_B_PASSWORD!)
    const { data, error } = await admin.from('tags').select('subsystem_id, discipline_id').eq('project_id', pid).limit(1).single()
    if (error) throw new Error(error.message)
    base = data
  }, 30_000)
  afterAll(async () => { for (let i = 0; i < ids.length; i += 100) await admin.from('tags').delete().in('id', ids.slice(i, i + 100)) }, 30_000)

  it('sin ciclos, máximo 4 niveles y mismo proyecto', async () => {
    const [a, b, c, d, e] = await tags(5)
    for (const [x, y] of [[b, a], [c, b], [d, c]]) expect((await set(leader, [[x, y]])).data).toMatchObject({ updated: 1, failed: [] })
    expect((await set(leader, [[a, a]])).data.failed[0].code).toBe('tag_parent_cycle')
    expect((await set(leader, [[a, d]])).data.failed[0].code).toBe('tag_parent_cycle')
    expect((await set(leader, [[e, d]])).data.failed[0].code).toBe('tag_parent_too_deep')
    expect((await set(leader, [[a, e]])).data.failed[0].code).toBe('tag_parent_too_deep')
    const { data: other } = await admin.from('tags').select('id').neq('project_id', pid).limit(1).single()
    expect((await set(leader, [[e, other!.id]])).data.failed[0].code).toBe('tag_parent_other_project')
    const { data: fam } = await leader.rpc('tag_family', { p_tag_id: b })
    expect(fam.map((r: { tag_id: string; level: number }) => [r.tag_id, r.level])).toEqual([[a, -1], [b, 0], [c, 1], [d, 2]])
  })

  it('líder uno a la vez; lote solo Propietario, Administrador o Arquitecto; inspector y ajeno no', async () => {
    const [a, b, c] = await tags(3)
    expect((await set(leader, [[b, a], [c, a]])).error?.code).toBe('42501')
    expect((await set(inspector, [[b, a]])).error?.code).toBe('42501')
    expect((await set(outsider, [[b, a]])).error?.code).toBe('42501')
    expect((await outsider.rpc('tag_family', { p_tag_id: a })).data).toEqual([])
    expect((await set(architect, [[b, a], [c, a]], 'service', true)).data).toMatchObject({ updated: 2 })
    const { data: log } = await admin.from('activity_log').select('payload').eq('action', 'tag.parent_set').order('created_at', { ascending: false }).limit(1).single()
    expect(log!.payload).toMatchObject({ project_id: pid, source: 'service', updated: 2 })
  })

  it('por REST no se escribe, pero el resto del tag sí', async () => {
    const [a, b] = await tags(2)
    expect((await architect.from('tags').update({ parent_tag_id: a, parent_source: 'manual' }).eq('id', b)).error?.code).toBe('42501')
    expect((await architect.from('tags').update({ parent_source: 'none' }).eq('id', b)).error?.code).toBe('42501')
    expect((await architect.from('tags').update({ service: 'bomba P-1' }).eq('id', b)).error).toBeNull()
  })

  it('el lote no pisa lo decidido (a mano o «sin equipo»); borrar el equipo lo deja por decidir', async () => {
    const [a, b, manual, none] = await tags(4)
    await set(leader, [[manual, a]]); await set(leader, [[none, null]])
    expect(await row(none)).toEqual({ parent_tag_id: null, parent_source: 'none' })
    expect((await set(architect, [[manual, b], [none, b]], 'service', true)).data).toMatchObject({ updated: 0, skipped: 2 })
    expect(await row(manual)).toEqual({ parent_tag_id: a, parent_source: 'manual' })
    expect((await admin.from('tags').delete().eq('id', a)).error).toBeNull()
    expect(await row(manual)).toEqual({ parent_tag_id: null, parent_source: null })
  })

  it('500 por lote en tiempo de API, sin ensuciar liberaciones ni requisitos', async () => {
    const [root, ...rest] = await tags(501)
    await admin.rpc('tag_requirements_refresh', { p_project_id: pid })
    const state = async () => ({
      gates: (await admin.from('system_gate_status').select('*').order('system_id').limit(1000)).data,
      dirty: (await admin.from('tag_requirement_dirty').select('*', { count: 'exact', head: true })).count,
    })
    const before = await state()
    const t0 = Date.now()
    const { data, error } = await set(architect, rest.map(id => [id, root]), 'service', true)
    expect(error).toBeNull()
    expect(data).toMatchObject({ updated: 500, failed: [] })
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(await state()).toEqual(before)
    console.log(`500 padres en ${Date.now() - t0} ms`)
  }, 40_000)
})
