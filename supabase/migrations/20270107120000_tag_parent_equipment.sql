-- Equipo padre (propuesta «opción A» aprobada por Luis, 2026-12-22): un solo equipo padre por tag y el texto «Servicio»
-- de las listas de ingeniería, de donde salen las propuestas.
--
-- · tags.service = columna «SERVICIO» del índice («Medición de presión en descarga de bomba P-762005B»).
-- · tags.parent_tag_id = equipo al que pertenece (transmisor → bomba, solenoide → válvula → separador). Solo informa:
--   no mueve subsistemas ni toca ITR, certificados o liberaciones (ningún trigger de requisitos ni de gates lo mira).
-- · tags.parent_source = quién lo decidió: 'manual', 'service' (propuesta aceptada) o 'none' (se decidió que no tiene).
--   NULL = por decidir. Importar nunca lo toca.
-- · Guard: mismo proyecto, sin ciclos, máximo 4 niveles. Un usuario solo lo escribe por set_tag_parents.
-- · Las propuestas se calculan al leer (src/lib/tags/parent-proposals.ts): no hay tabla.

ALTER TABLE public.tags
  ADD COLUMN service text,
  ADD COLUMN parent_tag_id uuid REFERENCES public.tags(id) ON DELETE SET NULL,
  ADD COLUMN parent_source text,
  ADD CONSTRAINT tags_parent_source_check CHECK (
    CASE WHEN parent_tag_id IS NULL THEN parent_source IS NULL OR parent_source = 'none'
         ELSE parent_source IS NOT NULL AND parent_source IN ('manual', 'service') END);

CREATE INDEX tags_parent_tag_id_idx ON public.tags (parent_tag_id) WHERE parent_tag_id IS NOT NULL;

CREATE FUNCTION public.guard_tag_parent()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_up int; v_down int; v_cycle boolean; v_parent_project uuid;
BEGIN
  -- Invoker a propósito: un usuario solo lo cambia por set_tag_parents (dueño de la tabla), que audita y limita el lote.
  IF auth.uid() IS NOT NULL
     AND current_user <> pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public.tags'::regclass))
     AND (CASE WHEN TG_OP = 'INSERT' THEN NEW.parent_tag_id IS NOT NULL OR NEW.parent_source IS NOT NULL
              ELSE (NEW.parent_tag_id, NEW.parent_source) IS DISTINCT FROM (OLD.parent_tag_id, OLD.parent_source) END) THEN
    RAISE EXCEPTION 'tag_parent_rpc_only' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.project_id IS DISTINCT FROM OLD.project_id
     AND EXISTS (SELECT 1 FROM tags WHERE parent_tag_id = NEW.id) THEN
    RAISE EXCEPTION 'tag_parent_other_project' USING ERRCODE = '23503';
  END IF;
  -- Borrar el padre (ON DELETE SET NULL) deja el tag por decidir.
  IF NEW.parent_tag_id IS NULL THEN
    IF NEW.parent_source IS DISTINCT FROM 'none' THEN NEW.parent_source := NULL; END IF;
    RETURN NEW;
  END IF;
  IF NEW.parent_tag_id = NEW.id THEN RAISE EXCEPTION 'tag_parent_cycle' USING ERRCODE = '22023'; END IF;

  -- Dos cambios simultáneos podrían cerrar un ciclo que ninguno ve: uno a la vez por proyecto.
  PERFORM pg_advisory_xact_lock(hashtextextended('tag_parent:' || NEW.project_id::text, 0));

  SELECT project_id INTO v_parent_project FROM tags WHERE id = NEW.parent_tag_id;
  IF v_parent_project IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'tag_parent_other_project' USING ERRCODE = '23503';
  END IF;

  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_tag_id, 1 AS n FROM tags t WHERE t.id = NEW.parent_tag_id
    UNION ALL
    SELECT t.id, t.parent_tag_id, up.n + 1 FROM tags t JOIN up ON t.id = up.parent_tag_id WHERE up.n < 10
  )
  SELECT max(n), bool_or(id = NEW.id) INTO v_up, v_cycle FROM up;
  IF v_cycle THEN RAISE EXCEPTION 'tag_parent_cycle' USING ERRCODE = '22023'; END IF;

  WITH RECURSIVE down AS (
    SELECT NEW.id AS id, 1 AS n
    UNION ALL
    SELECT t.id, down.n + 1 FROM tags t JOIN down ON t.parent_tag_id = down.id WHERE down.n < 10
  )
  SELECT max(n) INTO v_down FROM down;
  IF v_up + v_down > 4 THEN RAISE EXCEPTION 'tag_parent_too_deep' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_tag_parent() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER tags_parent_guard BEFORE INSERT OR UPDATE OF parent_tag_id, parent_source, project_id ON public.tags
  FOR EACH ROW EXECUTE FUNCTION public.guard_tag_parent();

-- Única escritura desde la app. p_items = [{"tag_id", "parent_id" | null}]; parent_id null = sin equipo ('none').
-- Uno a la vez = Líder en adelante; en lote = Propietario, Administrador o Arquitecto. Con p_only_undecided (aceptar
-- propuestas) no pisa lo que alguien ya decidió. Una fila que incumple una regla se informa y no frena al resto.
CREATE FUNCTION public.set_tag_parents(p_project_id uuid, p_items jsonb, p_source text, p_only_undecided boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_org uuid; v_n int; r record; v_old public.tags; v_updated int := 0; v_skipped int := 0; v_failed jsonb := '[]'; v_log jsonb := '[]';
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_project_editor(p_project_id) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;
  SELECT org_id INTO v_org FROM projects WHERE id = p_project_id;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_items' USING ERRCODE = '22023'; END IF;
  v_n := jsonb_array_length(p_items);
  IF v_n = 0 OR v_n > 500 OR p_source IS NULL OR p_source NOT IN ('manual', 'service') THEN
    RAISE EXCEPTION 'invalid_items' USING ERRCODE = '22023';
  END IF;
  IF v_n > 1 AND NOT public.is_org_privileged(v_org) THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;

  FOR r IN SELECT (x ->> 'tag_id')::uuid AS tag_id, (x ->> 'parent_id')::uuid AS parent_id FROM jsonb_array_elements(p_items) x LOOP
    SELECT * INTO v_old FROM tags WHERE id = r.tag_id AND project_id = p_project_id FOR UPDATE;
    IF NOT FOUND THEN
      v_failed := v_failed || jsonb_build_object('tag_id', r.tag_id, 'code', 'not_found'); CONTINUE;
    END IF;
    IF p_only_undecided AND v_old.parent_source IS NOT NULL THEN v_skipped := v_skipped + 1; CONTINUE; END IF;
    BEGIN
      UPDATE tags SET parent_tag_id = r.parent_id, parent_source = CASE WHEN r.parent_id IS NULL THEN 'none' ELSE p_source END
      WHERE id = r.tag_id;
      v_updated := v_updated + 1;
      v_log := v_log || jsonb_build_object('tag', v_old.tag_number, 'from', v_old.parent_tag_id, 'to', r.parent_id);
    EXCEPTION WHEN invalid_parameter_value OR foreign_key_violation THEN
      v_failed := v_failed || jsonb_build_object('tag_id', r.tag_id, 'tag', v_old.tag_number, 'code',
        CASE WHEN SQLERRM IN ('tag_parent_cycle', 'tag_parent_too_deep', 'tag_parent_other_project') THEN SQLERRM ELSE 'not_found' END);
    END;
  END LOOP;

  IF v_updated > 0 THEN
    INSERT INTO activity_log (org_id, user_id, entity_type, entity_id, action, payload)
    VALUES (v_org, auth.uid(), CASE WHEN v_n = 1 THEN 'tag' ELSE 'project' END,
            CASE WHEN v_n = 1 THEN (p_items -> 0 ->> 'tag_id')::uuid ELSE p_project_id END, 'tag.parent_set',
            jsonb_build_object('project_id', p_project_id, 'source', p_source, 'updated', v_updated, 'changes', v_log));
  END IF;
  RETURN jsonb_build_object('updated', v_updated, 'skipped', v_skipped, 'failed', v_failed);
END;
$function$;
REVOKE ALL ON FUNCTION public.set_tag_parents(uuid, jsonb, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_tag_parents(uuid, jsonb, text, boolean) TO authenticated;

-- Ficha del tag: sus padres (level < 0, el más alto primero), él mismo (0) y sus componentes (1…3), con ITR aprobados
-- / total y punch A abiertos de cada uno. Invoker: la RLS de tags limita al proyecto.
CREATE FUNCTION public.tag_family(p_tag_id uuid)
 RETURNS TABLE (tag_id uuid, parent_id uuid, level int, tag_number text, description text, service text, subsystem_id uuid,
                itr_total int, itr_approved int, punch_a_open int)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_tag_id, 0 AS n FROM tags t WHERE t.id = p_tag_id
    UNION ALL
    SELECT t.id, t.parent_tag_id, up.n - 1 FROM tags t JOIN up ON t.id = up.parent_tag_id WHERE up.n > -4
  ),
  down AS (
    SELECT t.id, 0 AS n FROM tags t WHERE t.id = p_tag_id
    UNION ALL
    SELECT t.id, down.n + 1 FROM tags t JOIN down ON t.parent_tag_id = down.id WHERE down.n < 4
  ),
  fam AS (SELECT up.id, up.n FROM up UNION SELECT down.id, down.n FROM down)
  SELECT t.id, t.parent_tag_id, f.n, t.tag_number, t.description, t.service, t.subsystem_id,
         COALESCE(i.total, 0)::int, COALESCE(i.approved, 0)::int, COALESCE(p.n, 0)::int
  FROM fam f JOIN tags t ON t.id = f.id
  LEFT JOIN LATERAL (SELECT count(*) AS total, count(*) FILTER (WHERE x.status = 'approved') AS approved FROM itrs x WHERE x.tag_id = t.id) i ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM punches x WHERE x.tag_id = t.id AND x.category = 'A' AND x.status IN ('open', 'in_progress')) p ON true
  ORDER BY f.n, t.tag_number;
END;
$function$;
REVOKE ALL ON FUNCTION public.tag_family(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tag_family(uuid) TO authenticated, service_role;
