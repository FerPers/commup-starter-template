-- Cables y líneas como tags (propuesta de importadores aprobada por Luis, 2026-12-22). Entrega 1: base y cables.
--
-- · tags.kind = equipment (equipos e instrumentos) · cable · line. Lo fija el importador; un usuario no lo cambia por REST.
-- · tag_cables = datos del cable (1:1 con su tag). Los extremos guardan el texto de la lista y, si existe, el tag.
--   manual_fields = campos corregidos a mano: reimportar no los pisa. source_description = la descripción que puso la
--   importación: si el tag ya no la tiene, alguien la cambió y tampoco se pisa.
-- · engineering_import_issues = lo que una lista no permite cargar sin adivinar (números repetidos, HOLD). Cada
--   importación reemplaza lo suyo (proyecto × clase × archivo).
-- · Los cables no enseñan prefijos al detector de tipos («P608P-762402D» no es una bomba) ni entran a la revisión con IA
--   por firma (cada cable sería una firma).
-- · La foto del tag que congela la primera firma del ITR (A44) lleva los datos del cable.

ALTER TABLE public.tags
  ADD COLUMN kind text NOT NULL DEFAULT 'equipment'
  CONSTRAINT tags_kind_check CHECK (kind IN ('equipment', 'cable', 'line'));
CREATE INDEX tags_project_kind_idx ON public.tags (project_id, kind);

CREATE FUNCTION public.guard_tag_kind()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Las importaciones escriben con service role (sin auth.uid()); un usuario no cambia la clase.
  IF auth.uid() IS NOT NULL AND NEW.kind IS DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN 'equipment' ELSE OLD.kind END) THEN
    RAISE EXCEPTION 'tag_kind_import_only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_tag_kind() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tags_kind_guard BEFORE INSERT OR UPDATE OF kind ON public.tags
  FOR EACH ROW EXECUTE FUNCTION public.guard_tag_kind();

CREATE TABLE public.tag_cables (
  tag_id uuid PRIMARY KEY REFERENCES public.tags(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  cable_class text NOT NULL CHECK (cable_class IN ('mv', 'lv', 'instrument', 'fiber', 'data')),
  from_text text,
  to_text text,
  from_tag_id uuid REFERENCES public.tags(id) ON DELETE SET NULL,
  to_tag_id uuid REFERENCES public.tags(id) ON DELETE SET NULL,
  spec text,
  conductors int CHECK (conductors > 0),
  voltage text,
  signal_type text,
  length_m numeric(10,2) CHECK (length_m >= 0),
  conduit text,
  route text,
  notes text,
  source_doc text,
  source_description text,
  manual_fields text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tag_cables_project_idx ON public.tag_cables (project_id);
CREATE INDEX tag_cables_from_idx ON public.tag_cables (from_tag_id) WHERE from_tag_id IS NOT NULL;
CREATE INDEX tag_cables_to_idx ON public.tag_cables (to_tag_id) WHERE to_tag_id IS NOT NULL;

CREATE FUNCTION public.guard_tag_cable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tags WHERE id = NEW.tag_id AND project_id = NEW.project_id AND kind = 'cable') THEN
    RAISE EXCEPTION 'tag_cable_not_a_cable' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (SELECT 1 FROM tags WHERE id IN (NEW.from_tag_id, NEW.to_tag_id) AND project_id <> NEW.project_id) THEN
    RAISE EXCEPTION 'tag_cable_other_project' USING ERRCODE = '23503';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_tag_cable() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tag_cables_guard BEFORE INSERT OR UPDATE ON public.tag_cables
  FOR EACH ROW EXECUTE FUNCTION public.guard_tag_cable();

ALTER TABLE public.tag_cables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tag_cables FROM anon, authenticated;
GRANT SELECT ON public.tag_cables TO authenticated;
GRANT ALL ON public.tag_cables TO service_role;
CREATE POLICY tag_cables_select ON public.tag_cables FOR SELECT TO authenticated
  USING (project_id IN (SELECT public.get_my_project_ids()));

CREATE TABLE public.engineering_import_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('cable', 'line')),
  source_doc text NOT NULL,
  number text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('repeated', 'hold', 'other_kind')),
  row_no int,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX engineering_import_issues_project_idx ON public.engineering_import_issues (project_id, kind, source_doc);
ALTER TABLE public.engineering_import_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.engineering_import_issues FROM anon, authenticated;
GRANT SELECT ON public.engineering_import_issues TO authenticated;
GRANT ALL ON public.engineering_import_issues TO service_role;
CREATE POLICY engineering_import_issues_select ON public.engineering_import_issues FOR SELECT TO authenticated
  USING (project_id IN (SELECT public.get_my_project_ids()));

-- Corregir un dato del cable a mano: Propietario, Administrador o Arquitecto. El campo queda marcado y auditado.
CREATE FUNCTION public.update_tag_cable(p_tag_id uuid, p_changes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_old public.tag_cables; v_org uuid; v_keys text[]; v_new public.tag_cables;
BEGIN
  SELECT * INTO v_old FROM tag_cables WHERE tag_id = p_tag_id FOR UPDATE;
  SELECT org_id INTO v_org FROM projects WHERE id = v_old.project_id;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.is_project_editor(v_old.project_id) OR NOT public.is_org_privileged(v_org) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;
  SELECT array_agg(k) INTO v_keys FROM jsonb_object_keys(p_changes) k;
  IF v_keys IS NULL OR NOT v_keys <@ ARRAY['from_text', 'to_text', 'spec', 'conductors', 'voltage', 'length_m', 'conduit', 'route', 'notes'] THEN
    RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023';
  END IF;
  v_new := jsonb_populate_record(v_old, p_changes);
  -- Otro extremo en el texto = otro tag (o ninguno).
  IF 'from_text' = ANY (v_keys) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(t.id))[1] END INTO v_new.from_tag_id FROM tags t
    WHERE t.project_id = v_old.project_id AND t.kind = 'equipment'
      AND t.tag_key = upper(regexp_replace(v_new.from_text, '[[:space:]_./-]+', '', 'g'));
  END IF;
  IF 'to_text' = ANY (v_keys) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(t.id))[1] END INTO v_new.to_tag_id FROM tags t
    WHERE t.project_id = v_old.project_id AND t.kind = 'equipment'
      AND t.tag_key = upper(regexp_replace(v_new.to_text, '[[:space:]_./-]+', '', 'g'));
  END IF;
  UPDATE tag_cables SET from_text = v_new.from_text, to_text = v_new.to_text, from_tag_id = v_new.from_tag_id, to_tag_id = v_new.to_tag_id,
    spec = v_new.spec, conductors = v_new.conductors, voltage = v_new.voltage, length_m = v_new.length_m, conduit = v_new.conduit,
    route = v_new.route, notes = v_new.notes,
    manual_fields = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(v_old.manual_fields || v_keys) x)
  WHERE tag_id = p_tag_id;
  INSERT INTO activity_log (org_id, user_id, entity_type, entity_id, action, payload)
  VALUES (v_org, auth.uid(), 'tag', p_tag_id, 'tag.cable_updated', jsonb_build_object('project_id', v_old.project_id, 'changes', p_changes,
    'before', (SELECT jsonb_object_agg(k, to_jsonb(v_old) -> k) FROM unnest(v_keys) k)));
END;
$function$;
REVOKE ALL ON FUNCTION public.update_tag_cable(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_tag_cable(uuid, jsonb) TO authenticated;

-- ── Vistas y conteos por clase ──
CREATE OR REPLACE VIEW public.tag_list_v WITH (security_invoker = true) AS
SELECT tg.id,
    tg.project_id,
    p.org_id,
    tg.tag_number,
    tg.description,
    tg.status,
    tg.manufacturer,
    tg.model,
    tg.serial_number,
    tg.preservation_required,
    tg.pid_drawing,
    tg.created_at,
    tg.discipline_id,
    d.code AS discipline_code,
    d.name AS discipline_name,
    d.color AS discipline_color,
    tg.equipment_type_id,
    et.code AS equipment_type_code,
    et.name AS equipment_type_name,
    tg.subsystem_id,
    ss.code AS subsystem_code,
    ss.name AS subsystem_name,
    ss.system_id,
    s.code AS system_code,
    s.name AS system_name,
    s.area_id,
    a.code AS area_code,
    a.name AS area_name,
    (((((((((tg.tag_number || ' '::text) || COALESCE(tg.description, ''::text)) || ' '::text) || COALESCE(tg.manufacturer, ''::text)) || ' '::text) || COALESCE(tg.model, ''::text)) || ' '::text) || COALESCE(tg.pid_drawing, ''::text)) || ' '::text) || COALESCE(ss.code, ''::text) AS search_text,
    tg.kind
   FROM tags tg
     JOIN projects p ON p.id = tg.project_id
     LEFT JOIN disciplines d ON d.id = tg.discipline_id
     LEFT JOIN equipment_types et ON et.id = tg.equipment_type_id
     LEFT JOIN subsystems ss ON ss.id = tg.subsystem_id
     LEFT JOIN systems s ON s.id = ss.system_id
     LEFT JOIN areas a ON a.id = s.area_id;

CREATE OR REPLACE VIEW public.tag_360 WITH (security_invoker = true) AS
WITH itr_agg AS (
         SELECT i.tag_id,
            count(*) AS itr_total,
            count(*) FILTER (WHERE i.status = 'approved'::itr_status) AS itr_approved,
            count(*) FILTER (WHERE i.status <> 'approved'::itr_status) AS itr_open
           FROM itrs i
          WHERE i.tag_id IS NOT NULL
          GROUP BY i.tag_id
        ), punch_agg AS (
         SELECT p.tag_id,
            count(*) FILTER (WHERE p.category = 'A'::punch_category AND (p.status = ANY (ARRAY['open'::punch_status, 'in_progress'::punch_status]))) AS open_punches_a,
            count(*) FILTER (WHERE p.category = 'B'::punch_category AND (p.status = ANY (ARRAY['open'::punch_status, 'in_progress'::punch_status]))) AS open_punches_b,
            count(*) FILTER (WHERE p.category = 'C'::punch_category AND (p.status = ANY (ARRAY['open'::punch_status, 'in_progress'::punch_status]))) AS open_punches_c,
            count(*) FILTER (WHERE p.status = ANY (ARRAY['open'::punch_status, 'in_progress'::punch_status])) AS open_punches_total
           FROM punches p
          WHERE p.tag_id IS NOT NULL
          GROUP BY p.tag_id
        ), cert_agg AS (
         SELECT c.subsystem_id,
            count(*) FILTER (WHERE c.status = 'issued'::certificate_status) AS certs_issued,
            max(c.issued_date) FILTER (WHERE c.status = 'issued'::certificate_status) AS last_cert_date,
            string_agg(DISTINCT ph.code, ', '::text ORDER BY ph.code) FILTER (WHERE c.status = 'issued'::certificate_status) AS certs_summary
           FROM certificates c
             LEFT JOIN project_phases ph ON ph.id = c.phase_id
          WHERE c.subsystem_id IS NOT NULL
          GROUP BY c.subsystem_id
        ), preserv_agg AS (
         SELECT pp.tag_id,
            count(*) FILTER (WHERE pp.status = 'active'::preservation_plan_status) AS preservation_active_plans,
            min(pp.next_due_date) FILTER (WHERE pp.status = 'active'::preservation_plan_status) AS preservation_next_due
           FROM preservation_plans pp
          GROUP BY pp.tag_id
        ), hotspot_agg AS (
         SELECT h.tag_id,
            count(*) AS pid_hotspot_count,
            (array_agg(d_1.number ORDER BY h.created_at))[1] AS first_pid_drawing,
            (array_agg(d_1.id ORDER BY h.created_at))[1] AS first_pid_doc_id
           FROM pid_hotspots h
             JOIN document_revisions r_1 ON r_1.id = h.revision_id
             JOIN documents d_1 ON d_1.id = r_1.document_id AND d_1.current_revision_id = r_1.id
          GROUP BY h.tag_id
        )
 SELECT t.id AS tag_id,
    t.project_id,
    pr.org_id,
    t.tag_number,
    t.description,
    t.status::text AS tag_status,
    t.manufacturer,
    t.model,
    t.serial_number,
    t.preservation_required,
    t.pid_drawing,
    t.signal_type,
    t.sil_level,
    t.io_address,
    d.id AS discipline_id,
    d.code AS discipline_code,
    d.name AS discipline_name,
    d.color AS discipline_color,
    sub.id AS subsystem_id,
    sub.code AS subsystem_code,
    sub.name AS subsystem_name,
    sys.id AS system_id,
    sys.code AS system_code,
    sys.name AS system_name,
    a.id AS area_id,
    a.code AS area_code,
    a.name AS area_name,
    COALESCE(ia.itr_total, 0::bigint)::integer AS itr_total,
    COALESCE(ia.itr_approved, 0::bigint)::integer AS itr_approved,
    COALESCE(ia.itr_open, 0::bigint)::integer AS itr_open,
        CASE
            WHEN COALESCE(ia.itr_total, 0::bigint) = 0 THEN 0
            ELSE round(ia.itr_approved::numeric / ia.itr_total::numeric * 100::numeric)::integer
        END AS itr_pct,
        CASE
            WHEN COALESCE(ia.itr_total, 0::bigint) = 0 THEN 'grey'::text
            WHEN ia.itr_approved = ia.itr_total THEN 'green'::text
            WHEN ia.itr_approved > 0 THEN 'yellow'::text
            ELSE 'grey'::text
        END AS itr_semaforo,
    COALESCE(pa.open_punches_a, 0::bigint)::integer AS open_punches_a,
    COALESCE(pa.open_punches_b, 0::bigint)::integer AS open_punches_b,
    COALESCE(pa.open_punches_c, 0::bigint)::integer AS open_punches_c,
    COALESCE(pa.open_punches_total, 0::bigint)::integer AS open_punches_total,
    COALESCE(ca.certs_issued, 0::bigint)::integer AS certs_issued,
    ca.last_cert_date,
    ca.certs_summary,
    pra.preservation_next_due,
    COALESCE(pra.preservation_active_plans, 0::bigint)::integer AS preservation_active_plans,
    COALESCE(ha.pid_hotspot_count, 0::bigint)::integer AS pid_hotspot_count,
    ha.first_pid_drawing,
    ha.first_pid_doc_id,
        CASE
            WHEN COALESCE(pa.open_punches_a, 0::bigint) > 0 THEN 'red'::text
            WHEN COALESCE(ia.itr_total, 0::bigint) = 0 THEN 'grey'::text
            WHEN ia.itr_approved = ia.itr_total AND COALESCE(pa.open_punches_b, 0::bigint) = 0 THEN 'green'::text
            ELSE 'yellow'::text
        END AS semaforo_global,
    t.kind
   FROM tags t
     JOIN projects pr ON pr.id = t.project_id
     JOIN subsystems sub ON sub.id = t.subsystem_id
     JOIN systems sys ON sys.id = sub.system_id
     JOIN areas a ON a.id = sys.area_id
     JOIN disciplines d ON d.id = t.discipline_id
     LEFT JOIN itr_agg ia ON ia.tag_id = t.id
     LEFT JOIN punch_agg pa ON pa.tag_id = t.id
     LEFT JOIN cert_agg ca ON ca.subsystem_id = sub.id
     LEFT JOIN preserv_agg pra ON pra.tag_id = t.id
     LEFT JOIN hotspot_agg ha ON ha.tag_id = t.id;

DROP FUNCTION public.tag_discipline_counts(uuid, uuid);
CREATE FUNCTION public.tag_discipline_counts(p_project_id uuid, p_subsystem_id uuid DEFAULT NULL::uuid, p_kind text DEFAULT NULL::text)
 RETURNS TABLE(discipline_code text, discipline_name text, discipline_color text, n bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT d.code, d.name, d.color, count(*)::bigint
  FROM public.tags tg
  JOIN public.disciplines d ON d.id = tg.discipline_id
  WHERE tg.project_id = p_project_id
    AND (p_subsystem_id IS NULL OR tg.subsystem_id = p_subsystem_id)
    AND (p_kind IS NULL OR tg.kind = p_kind)
  GROUP BY d.code, d.name, d.color
  ORDER BY d.code
$function$;
GRANT EXECUTE ON FUNCTION public.tag_discipline_counts(uuid, uuid, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.tag_discipline_counts(uuid, uuid, text) FROM PUBLIC, anon;

-- ── Solo equipos en la detección de tipos y en la revisión con IA ──
CREATE OR REPLACE FUNCTION public.tag_type_groups(p_project_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE v_org uuid; v_groups jsonb; v_learned jsonb; v_untyped int;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_project_member(p_project_id) THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  SELECT org_id INTO v_org FROM projects WHERE id = p_project_id;

  WITH u AS (
    SELECT t.id, t.tag_number, t.description, t.discipline_id,
           public.tag_number_prefix(t.tag_number) AS prefix, public.tag_desc_norm(t.description) AS desc_norm
    FROM tags t WHERE t.project_id = p_project_id AND t.equipment_type_id IS NULL AND t.kind = 'equipment'
  ),
  g AS (
    SELECT u.prefix, u.discipline_id, u.desc_norm, count(*)::int AS n,
           (array_agg(u.tag_number ORDER BY u.tag_number))[1:8] AS samples,
           mode() WITHIN GROUP (ORDER BY u.description) AS description
    FROM u GROUP BY u.prefix, u.discipline_id, u.desc_norm
  )
  SELECT COALESCE(sum(n), 0)::int,
         COALESCE(jsonb_agg(jsonb_build_object(
           'prefix', g.prefix, 'discipline_id', g.discipline_id, 'discipline_code', d.code, 'discipline_name', d.name,
           'desc_norm', g.desc_norm, 'description', g.description, 'n', g.n, 'samples', to_jsonb(g.samples))
           ORDER BY g.n DESC, g.prefix, g.desc_norm) FILTER (WHERE g.rk <= 500), '[]')
  INTO v_untyped, v_groups
  FROM (SELECT g.*, row_number() OVER (ORDER BY g.n DESC, g.prefix, g.desc_norm) AS rk FROM g) g
  LEFT JOIN disciplines d ON d.id = g.discipline_id;

  -- Prefijo aprendido: tipos usados por los tags tipados de la org con ese prefijo (el TS decide si hay mayoría).
  WITH typed AS (
    SELECT public.tag_number_prefix(t.tag_number) AS prefix, t.equipment_type_id
    FROM tags t JOIN projects p ON p.id = t.project_id
    WHERE p.org_id = v_org AND t.equipment_type_id IS NOT NULL AND t.kind = 'equipment'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('prefix', prefix, 'equipment_type_id', equipment_type_id, 'n', n) ORDER BY prefix, n DESC), '[]')
  INTO v_learned
  FROM (SELECT prefix, equipment_type_id, count(*)::int AS n FROM typed WHERE prefix <> '' GROUP BY 1, 2) x;

  RETURN jsonb_build_object('untyped', v_untyped, 'groups', v_groups, 'learned', v_learned);
END;
$function$;

CREATE OR REPLACE FUNCTION public.tag_type_group_tags(p_project_id uuid, p_prefix text, p_discipline_id uuid, p_desc_norm text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_project_member(p_project_id) THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  RETURN COALESCE((
    SELECT array_agg(t.id ORDER BY t.tag_number) FROM tags t
    WHERE t.project_id = p_project_id AND t.equipment_type_id IS NULL AND t.kind = 'equipment'
      AND public.tag_number_prefix(t.tag_number) = COALESCE(p_prefix, '')
      AND t.discipline_id IS NOT DISTINCT FROM p_discipline_id
      AND public.tag_desc_norm(t.description) = COALESCE(p_desc_norm, '')), '{}');
END;
$function$;

CREATE OR REPLACE FUNCTION public.tag_ai_signatures(p_project_id uuid, p_status text DEFAULT 'all'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
 SET work_mem TO '32MB'
AS $function$
DECLARE v_org uuid; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_project_member(p_project_id) THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  SELECT org_id INTO v_org FROM projects WHERE id = p_project_id;

  WITH active AS (
    SELECT DISTINCT ON (tp.code) tp.code,
           EXISTS (SELECT 1 FROM project_disciplines pd WHERE pd.project_id = p_project_id AND pd.discipline_id = tp.discipline_id) AS in_scope
    FROM itr_templates tp
    WHERE tp.org_id = v_org AND tp.is_active
      AND tp.phase_id IN (SELECT ph.id FROM project_phases ph WHERE ph.org_id = v_org)
      AND NOT EXISTS (SELECT 1 FROM itr_template_items i
                      WHERE i.template_id = tp.id AND i.item_type::text = 'table' AND i.options -> 'rows' ->> 'mode' = 'source')
    ORDER BY tp.code, tp.version DESC, tp.created_at DESC
  ),
  rules AS (
    SELECT m.equipment_type_id, array_agg(DISTINCT a.code ORDER BY a.code) AS codes
    FROM equipment_type_templates m
    JOIN itr_templates mt ON mt.id = m.itr_template_id
    JOIN active a ON a.code = mt.code AND a.in_scope
    WHERE m.org_id = v_org AND m.status = 'accepted'
    GROUP BY m.equipment_type_id
  ),
  u AS (
    SELECT t.tag_number, t.description, t.discipline_id, t.equipment_type_id, t.sil_level, t.fluid_type, t.signal_type,
           public.tag_number_prefix(t.tag_number) AS prefix, public.tag_desc_norm(t.description) AS desc_norm
    FROM tags t WHERE t.project_id = p_project_id AND t.equipment_type_id IS NOT NULL AND t.kind = 'equipment'
  ),
  g AS (
    SELECT u.equipment_type_id, u.prefix, u.discipline_id, u.desc_norm, count(*)::int AS n,
           (array_agg(u.tag_number ORDER BY u.tag_number))[1:6] AS samples,
           mode() WITHIN GROUP (ORDER BY u.description) AS description,
           mode() WITHIN GROUP (ORDER BY u.sil_level) AS sil_level,
           mode() WITHIN GROUP (ORDER BY u.fluid_type) AS fluid_type,
           mode() WITHIN GROUP (ORDER BY u.signal_type) AS signal_type
    FROM u GROUP BY 1, 2, 3, 4
  ),
  gr AS (
    SELECT g.*, r.codes AS base, rev.id AS review_id,
           CASE WHEN rev.id IS NULL THEN 'pending' WHEN rev.base_codes = r.codes THEN 'reviewed' ELSE 'stale' END AS review_state
    FROM g JOIN rules r ON r.equipment_type_id = g.equipment_type_id
    LEFT JOIN tag_itr_ai_reviews rev ON rev.project_id = p_project_id AND rev.equipment_type_id = g.equipment_type_id
      AND rev.prefix = g.prefix AND rev.discipline_id IS NOT DISTINCT FROM g.discipline_id AND rev.desc_norm = g.desc_norm
  ),
  props AS (
    SELECT p.review_id,
           jsonb_agg(jsonb_build_object('id', p.id, 'code', p.template_code, 'action', p.action, 'confidence', p.confidence, 'reason', p.reason,
                                        'status', p.status, 'applied_tags', p.applied_tags, 'skipped_tags', p.skipped_tags)
                     ORDER BY p.status <> 'proposed', p.action, p.template_code) AS list,
           count(*) FILTER (WHERE p.status = 'proposed')::int AS open
    FROM tag_itr_ai_proposals p WHERE p.project_id = p_project_id GROUP BY p.review_id
  ),
  full_rows AS (
    SELECT gr.*, COALESCE(props.list, '[]') AS proposals, COALESCE(props.open, 0) AS open
    FROM gr LEFT JOIN props ON props.review_id = gr.review_id
  ),
  filtered AS (
    SELECT * FROM full_rows
    WHERE p_status = 'all' OR (p_status = 'pending' AND review_state <> 'reviewed') OR (p_status = 'open' AND open > 0)
  )
  SELECT jsonb_build_object(
    'groups_total', (SELECT count(*) FROM full_rows),
    'tags_total', (SELECT COALESCE(sum(n), 0) FROM full_rows),
    'pending', (SELECT count(*) FROM full_rows WHERE review_state = 'pending'),
    'stale', (SELECT count(*) FROM full_rows WHERE review_state = 'stale'),
    'reviewed', (SELECT count(*) FROM full_rows WHERE review_state = 'reviewed'),
    'open_proposals', (SELECT COALESCE(sum(open), 0) FROM full_rows),
    'no_rules', (SELECT jsonb_build_object('groups', count(*), 'tags', COALESCE(sum(n), 0)) FROM g WHERE g.equipment_type_id NOT IN (SELECT equipment_type_id FROM rules)),
    'filtered', (SELECT count(*) FROM filtered),
    'groups', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'equipment_type_id', f.equipment_type_id, 'type_code', e.code, 'type_name', e.name,
                 'prefix', f.prefix, 'discipline_id', f.discipline_id, 'discipline_code', d.code, 'discipline_name', d.name,
                 'desc_norm', f.desc_norm, 'description', f.description, 'n', f.n, 'samples', to_jsonb(f.samples),
                 'sil_level', f.sil_level, 'fluid_type', f.fluid_type, 'signal_type', f.signal_type,
                 'base', to_jsonb(f.base), 'review_state', f.review_state, 'proposals', f.proposals, 'open', f.open)
                 ORDER BY f.open DESC, f.n DESC, e.code, f.prefix, f.desc_norm), '[]')
               FROM (SELECT * FROM filtered ORDER BY open DESC, n DESC, equipment_type_id, prefix, desc_norm LIMIT p_limit OFFSET p_offset) f
               JOIN equipment_types e ON e.id = f.equipment_type_id
               LEFT JOIN disciplines d ON d.id = f.discipline_id)
  ) INTO v_res;
  RETURN v_res;
END;
$function$;

-- ── Foto del tag en la primera firma ──
CREATE OR REPLACE FUNCTION public.itr_tag_snapshot(p_tag_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'tag_number', t.tag_number, 'description', t.description, 'manufacturer', t.manufacturer, 'model', t.model,
    'serial_number', t.serial_number, 'datasheet_number', t.datasheet_number, 'revision', t.revision,
    'pid_drawing', t.pid_drawing, 'range_min', t.range_min, 'range_max', t.range_max, 'eng_unit', t.eng_unit,
    'junction_box', t.junction_box)
    || CASE WHEN c.tag_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'cable_from', c.from_text, 'cable_to', c.to_text, 'cable_spec', c.spec, 'cable_conductors', c.conductors,
      'cable_voltage', c.voltage, 'cable_length_m', c.length_m) END
  FROM tags t LEFT JOIN tag_cables c ON c.tag_id = t.id WHERE t.id = p_tag_id
$function$;

-- ── Los cables no se dibujan en el P&ID: fuera de la cobertura de pines y de «tags sin pin» ──
CREATE OR REPLACE FUNCTION public.compute_project_pid_coverage(p_project_id uuid)
 RETURNS TABLE(system_id uuid, tags_total integer, tags_pinned integer, tags_cited integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = p_project_id) THEN RETURN; END IF;
  IF auth.uid() IS NOT NULL AND NOT public.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH cur AS (
    SELECT d.number, d.current_revision_id AS rev FROM documents d
    WHERE d.project_id = p_project_id AND d.doc_type = 'pid' AND d.current_revision_id IS NOT NULL
  ),
  pinned AS (SELECT DISTINCT h.tag_id FROM pid_hotspots h JOIN cur ON cur.rev = h.revision_id),
  t AS (
    SELECT t.id, ss.system_id, upper(btrim(regexp_replace(t.pid_drawing, '\s+', ' ', 'g'))) AS ref
    FROM tags t JOIN subsystems ss ON ss.id = t.subsystem_id
    WHERE t.project_id = p_project_id AND t.kind <> 'cable'
  )
  SELECT s.id,
         COUNT(t.id)::int,
         COUNT(t.id) FILTER (WHERE pinned.tag_id IS NOT NULL)::int,
         COUNT(t.id) FILTER (WHERE EXISTS (SELECT 1 FROM cur WHERE cur.number = t.ref))::int
  FROM systems s
  LEFT JOIN t ON t.system_id = s.id
  LEFT JOIN pinned ON pinned.tag_id = t.id
  WHERE s.project_id = p_project_id
  GROUP BY s.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.system_pid_sheets(p_system_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_project uuid; v_res jsonb;
BEGIN
  SELECT project_id INTO v_project FROM systems WHERE id = p_system_id;
  IF v_project IS NULL OR auth.uid() IS NULL OR NOT public.is_project_member(v_project) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  WITH st AS (
    SELECT t.id, t.tag_number, NULLIF(upper(btrim(regexp_replace(COALESCE(t.pid_drawing, ''), '\s+', ' ', 'g'))), '') AS ref
    FROM tags t JOIN subsystems ss ON ss.id = t.subsystem_id
    WHERE ss.system_id = p_system_id AND t.project_id = v_project AND t.kind <> 'cable'
  ),
  cur AS (
    SELECT d.id, d.number, d.title, d.current_revision_id AS rev, r.rev AS rev_label, r.status AS rev_status
    FROM documents d JOIN document_revisions r ON r.id = d.current_revision_id
    WHERE d.project_id = v_project AND d.doc_type = 'pid'
  ),
  pins AS (
    SELECT DISTINCT cur.id AS document_id, h.tag_id
    FROM pid_hotspots h JOIN cur ON cur.rev = h.revision_id JOIN st ON st.id = h.tag_id
  ),
  marks AS (
    SELECT cur.id AS document_id, count(*)::int AS n, count(*) FILTER (WHERE m.needs_review)::int AS review,
           count(DISTINCT m.page_num)::int AS pages
    FROM pid_markups m JOIN cur ON cur.rev = m.revision_id
    WHERE m.layer = 'losh' AND (m.system_id = p_system_id OR m.other_system_id = p_system_id)
    GROUP BY cur.id
  ),
  sheet AS (
    SELECT cur.*,
           (SELECT count(*) FROM st WHERE st.ref = cur.number)::int AS cited,
           (SELECT count(*) FROM pins WHERE pins.document_id = cur.id)::int AS pinned,
           (SELECT count(*) FROM st WHERE st.ref = cur.number OR st.id IN (SELECT tag_id FROM pins WHERE pins.document_id = cur.id))::int AS tags,
           COALESCE(marks.n, 0) AS markups, COALESCE(marks.review, 0) AS markups_review, COALESCE(marks.pages, 0) AS markup_pages
    FROM cur LEFT JOIN marks ON marks.document_id = cur.id
  ),
  pinned_any AS (SELECT DISTINCT tag_id FROM pins),
  unpinned AS (
    SELECT st.id, st.tag_number, st.ref, cur.id AS document_id
    FROM st LEFT JOIN cur ON cur.number = st.ref
    WHERE st.id NOT IN (SELECT tag_id FROM pinned_any)
  )
  SELECT jsonb_build_object(
    'tags_total', (SELECT count(*) FROM st),
    'tags_pinned', (SELECT count(*) FROM pinned_any),
    'sheets', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'document_id', id, 'number', number, 'title', title, 'revision_id', rev, 'rev', rev_label, 'rev_status', rev_status,
                 'tags', tags, 'cited', cited, 'pinned', pinned, 'markups', markups, 'markups_review', markups_review, 'markup_pages', markup_pages)
                 ORDER BY number), '[]')
               FROM sheet WHERE cited > 0 OR pinned > 0 OR markups > 0),
    'missing', (SELECT COALESCE(jsonb_agg(jsonb_build_object('number', ref, 'tags', n) ORDER BY ref), '[]')
                FROM (SELECT st.ref, count(*)::int AS n FROM st WHERE st.ref IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cur WHERE cur.number = st.ref) GROUP BY st.ref) x),
    'unpinned_total', (SELECT count(*) FROM unpinned),
    'unpinned', (SELECT COALESCE(jsonb_agg(jsonb_build_object('tag_id', id, 'tag_number', tag_number, 'drawing', ref, 'document_id', document_id) ORDER BY tag_number), '[]')
                 FROM (SELECT * FROM unpinned ORDER BY tag_number LIMIT 100) u)
  ) INTO v_res;
  RETURN v_res;
END;
$function$;
